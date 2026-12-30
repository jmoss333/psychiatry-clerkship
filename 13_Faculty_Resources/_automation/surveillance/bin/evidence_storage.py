"""Lossless storage envelope; logical packet identities and audit records never change."""
import argparse
from copy import deepcopy
from collections import Counter
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

EXPANDED_LIMIT = 64_000_000
LEGACY_INBOX_LIMIT = 8_000_000
PART_LIMIT = 1_000_000
FIELDS = {'candidates', 'questionSnapshots', 'passages', 'diff', 'readings'}


def serialized(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def targets(state):
    for index, packet in enumerate(state.get('packets', [])):
        for field in sorted(FIELDS & packet.keys()):
            yield ['packets', index, field], packet[field]
    for source, row in state.get('latestValid', {}).items():
        if 'text' in row:
            yield ['latestValid', source, 'text'], row['text']


def parent(state, path):
    if not isinstance(path, list) or len(path) != 3:
        raise ValueError('Invalid snapshot path')
    group, key, field = path
    if group == 'packets' and type(key) is int and 0 <= key < len(state.get('packets', [])) and field in FIELDS:
        return state['packets'][key]
    if group == 'latestValid' and isinstance(key, str) and key in state.get('latestValid', {}) and field == 'text':
        return state['latestValid'][key]
    raise ValueError('Invalid snapshot path')


def encode_inbox(state):
    if 'storageVersion' in state:
        raise ValueError('Expected expanded evidence')
    if len(serialized(state).encode()) > EXPANDED_LIMIT:
        raise ValueError('Expanded evidence exceeds supported size')
    values = [(path, serialized(value)) for path, value in targets(state)]
    counts = Counter(value for _, value in values)
    stored = deepcopy(state)
    snapshots, references = {}, []
    for path, value in values:
        if counts[value] < 2 or len(value.encode()) < 256:
            continue
        digest = hashlib.sha256(value.encode()).hexdigest()
        if digest in snapshots and snapshots[digest] != value:
            raise ValueError('Snapshot digest collision')
        snapshots[digest] = value
        del parent(stored, path)[path[-1]]
        references.append({'path': path, 'snapshot': digest})
    if not references:
        return stored
    envelope = {'storageVersion': 1, 'state': stored, 'snapshots': snapshots, 'references': references}
    # Escaping the shared JSON strings can occasionally cost more than inline data.
    return envelope if len(serialized(envelope).encode()) < len(serialized(state).encode()) else deepcopy(state)


def decode_inbox(stored):
    if not isinstance(stored, dict):
        raise ValueError('Invalid inbox')
    if 'storageVersion' not in stored:
        return deepcopy(stored)
    if type(stored['storageVersion']) is not int or stored['storageVersion'] != 1 or set(stored) != {
            'storageVersion', 'state', 'snapshots', 'references'}:
        raise ValueError('Unsupported evidence storage')
    state, snapshots, refs = stored['state'], stored['snapshots'], stored['references']
    if not isinstance(state, dict) or 'storageVersion' in state or not isinstance(snapshots, dict) or not isinstance(refs, list):
        raise ValueError('Malformed shared snapshots')
    parsed = {}
    for digest, value in snapshots.items():
        if not isinstance(value, str) or hashlib.sha256(value.encode()).hexdigest() != digest:
            raise ValueError('Snapshot integrity check failed')
        parsed[digest] = json.loads(value)
    state = deepcopy(state)
    used = set()
    expanded_bytes = len(serialized(state).encode())
    for ref in refs:
        if not isinstance(ref, dict) or set(ref) != {'path', 'snapshot'} or ref['snapshot'] not in parsed:
            raise ValueError('Missing shared snapshot')
        target = parent(state, ref['path'])
        field = ref['path'][-1]
        if field in target:
            raise ValueError('Snapshot would overwrite evidence')
        expanded_bytes += len(snapshots[ref['snapshot']].encode()) + len(serialized(field).encode()) + 2
        if expanded_bytes > EXPANDED_LIMIT:
            raise ValueError('Expanded evidence exceeds supported size')
        target[field] = deepcopy(parsed[ref['snapshot']])
        used.add(ref['snapshot'])
    if used != set(snapshots):
        raise ValueError('Unreferenced shared snapshot')
    return state


def _read_bounded(path, limit):
    with path.open('rb') as source:
        value = source.read(limit + 1)
    if len(value) > limit:
        raise ValueError('Evidence file exceeds supported size')
    return value


def _read_index(path):
    stored = json.loads(_read_bounded(path, LEGACY_INBOX_LIMIT).decode('utf-8'))
    if not isinstance(stored, dict):
        raise ValueError('Invalid inbox')
    return stored


def _archive_parts(index):
    parts = index.get('parts')
    max_parts = (EXPANDED_LIMIT + PART_LIMIT - 1) // PART_LIMIT
    if (set(index) != {'storageVersion', 'parts'} or type(index['storageVersion']) is not int
            or not isinstance(parts, list) or not 1 <= len(parts) <= max_parts):
        raise ValueError('Invalid evidence archive manifest')
    for part in parts:
        if (not isinstance(part, dict) or set(part) != {'sha256', 'bytes'}
                or not isinstance(part['sha256'], str)
                or not re.fullmatch('[0-9a-f]{64}', part['sha256'])
                or type(part['bytes']) is not int or not 1 <= part['bytes'] <= PART_LIMIT):
            raise ValueError('Invalid evidence archive part')
    if sum(part['bytes'] for part in parts) > EXPANDED_LIMIT:
        raise ValueError('Evidence archive exceeds supported size')
    return parts


def _parts_dir(path):
    return path.with_name(path.name + '.parts')


def _read_part(path, part):
    value = _read_bounded(path, part['bytes'])
    if len(value) != part['bytes'] or hashlib.sha256(value).hexdigest() != part['sha256']:
        raise ValueError('Evidence archive part integrity check failed')
    return value


def read_inbox(path, *, allow_sharded=True):
    """Load any supported storage format and return the same logical inbox."""
    stored = _read_index(path)
    if stored.get('storageVersion') != 2:
        return decode_inbox(stored)
    if not allow_sharded:
        raise ValueError('Sharded evidence writer is disabled; existing evidence is retained')
    parts = _archive_parts(stored)
    payload = b''.join(_read_part(_parts_dir(path) / (part['sha256'] + '.part'), part)
                       for part in parts)
    with gzip.GzipFile(fileobj=io.BytesIO(payload)) as archive:
        expanded = archive.read(EXPANDED_LIMIT + 1)
    if len(expanded) > EXPANDED_LIMIT:
        raise ValueError('Evidence archive expands past supported size')
    return decode_inbox(json.loads(expanded.decode('utf-8')))


def _atomic_bytes(path, value):
    with NamedTemporaryFile(dir=path.parent, prefix=f'.{path.name}.', delete=False) as tmp:
        staged = Path(tmp.name)
        try:
            tmp.write(value)
            tmp.close()
            staged.replace(path)
        finally:
            staged.unlink(missing_ok=True)


def write_inbox(path, state, *, sharded=False):
    """Publish the manifest last, retaining every byte needed by the old inbox on failure."""
    value = (serialized(encode_inbox(state)) + '\n').encode('utf-8')
    if not sharded and len(value) > LEGACY_INBOX_LIMIT:
        raise ValueError('Legacy evidence inbox exceeds 8 MB; keep the compatible archive reader')
    old_index = _read_index(path) if path.exists() else {}
    parts_dir = _parts_dir(path)
    old_parts = ({p['sha256'] for p in _archive_parts(old_index)}
                 if old_index.get('storageVersion') == 2 else set())
    path.parent.mkdir(parents=True, exist_ok=True)
    created = []
    new_parts = set()
    capacity = None
    try:
        if sharded:
            if len(value) - 1 > EXPANDED_LIMIT:
                raise ValueError('Evidence archive expands past supported size')
            payload = gzip.compress(value[:-1], compresslevel=6, mtime=0)
            if len(payload) > EXPANDED_LIMIT:
                raise ValueError('Evidence archive exceeds supported size')
            parts_dir.mkdir(exist_ok=True)
            parts = []
            for start in range(0, len(payload), PART_LIMIT):
                block = payload[start:start + PART_LIMIT]
                digest = hashlib.sha256(block).hexdigest()
                part = {'sha256': digest, 'bytes': len(block)}
                target = parts_dir / (digest + '.part')
                if target.exists():
                    _read_part(target, part)
                else:
                    _atomic_bytes(target, block)
                    created.append(target)
                parts.append(part)
                new_parts.add(digest)
            value = (serialized({'storageVersion': 2, 'parts': parts}) + '\n').encode('utf-8')
            capacity = {'archiveBytes': len(payload) + len(value), 'partCount': len(parts),
                        'logicalBytes': len(serialized(state).encode('utf-8'))}
        _atomic_bytes(path, value)
    except Exception:
        for fragment in created:
            fragment.unlink(missing_ok=True)
        raise
    for digest in old_parts - new_parts:
        (parts_dir / (digest + '.part')).unlink(missing_ok=True)
    return capacity


def _main():
    from review_packets import validate_state

    parser = argparse.ArgumentParser(description='Convert a local inbox without collecting evidence.')
    parser.add_argument('--state', type=Path, required=True)
    parser.add_argument('--format', choices=('legacy', 'sharded'), required=True)
    args = parser.parse_args()
    try:
        state = read_inbox(args.state)
        validate_state(state)
        write_inbox(args.state, state, sharded=args.format == 'sharded')
    except ValueError as exc:
        parser.exit(2, f'{exc}\n')


if __name__ == '__main__':
    _main()
