#!/usr/bin/env python3
"""Bounded weekly collector: exit 0 quiet, 1 changed, 2 incomplete. No clinical edits."""
import argparse
import difflib
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

import lib_surveillance as L
import run_firecrawl_pilot as R
from question_impact import scan_impacts
from evidence_storage import EXPANDED_LIMIT, LEGACY_INBOX_LIMIT, read_inbox, write_inbox
from review_packets import merge_observation, validate_state

STORAGE_LIMIT_BYTES = LEGACY_INBOX_LIMIT
STORAGE_WARNING_BYTES = 6_400_000  # 80%; advisory, never a faculty disposition.

DEFAULT_STATE = Path(L.SURV_ROOT) / 'history/firecrawl/inbox.json'


def atomic_json(path, value, *, compact=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    text = (json.dumps(value, ensure_ascii=False, separators=(',', ':')) if compact
            else json.dumps(value, ensure_ascii=False, indent=2)) + '\n'
    if len(text.encode()) > STORAGE_LIMIT_BYTES:
        # Keep every record and the existing byte cap; discard indentation only.
        text = json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n'
    if len(text.encode()) > STORAGE_LIMIT_BYTES:
        raise ValueError('Evidence inbox exceeds supported size; retain existing state and review storage')
    temp = path.with_suffix('.tmp')
    temp.write_text(text)
    temp.replace(path)


def storage_capacity(path):
    """Measure persisted UTF-8 bytes, including whitespace; never rewrite evidence."""
    used = path.stat().st_size
    return {'usedBytes': used, 'limitBytes': STORAGE_LIMIT_BYTES,
            'remainingBytes': max(0, STORAGE_LIMIT_BYTES - used),
            'warningBytes': STORAGE_WARNING_BYTES,
            'status': 'warning' if used >= STORAGE_WARNING_BYTES else 'ok'}


def storage_message(capacity):
    archive = (f" Compressed archive: {capacity['archiveBytes']:,} stored bytes in "
               f"{capacity['partCount']} part(s) plus the manifest.") if 'archiveBytes' in capacity else ''
    return (f"Evidence storage: {capacity['usedBytes']:,} / {capacity['limitBytes']:,} bytes "
            f"({100 * capacity['usedBytes'] / capacity['limitBytes']:.1f}%); "
            f"{capacity['remainingBytes']:,} bytes remaining. "
            + ('Storage warning: at or above 80%. Arrange additional evidence storage before the limit is reached. '
               if capacity['status'] == 'warning' else '')
            + 'All review evidence is retained. Storage status does not establish examination completeness or faculty approval.'
            + archive)


def report_storage(path, archive=None):
    if archive is None:
        capacity = storage_capacity(path)
    else:
        used = archive['logicalBytes']
        warning = EXPANDED_LIMIT * 4 // 5
        capacity = {'usedBytes': used, 'limitBytes': EXPANDED_LIMIT, 'warningBytes': warning,
                    'remainingBytes': EXPANDED_LIMIT - used,
                    'status': 'warning' if used >= warning else 'ok', **archive}
    message = storage_message(capacity)
    print(message)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a', encoding='utf-8') as summary:
            summary.write('## Surveillance storage capacity\n\n' + message + '\n\n')
    if capacity['status'] == 'warning' and os.environ.get('GITHUB_ACTIONS') == 'true':
        print('::warning title=Surveillance storage capacity::' + message)
    return capacity


def change_passages(row, prior):
    """Scan complete snapshot changes, including changes outside precise maps."""
    passages = list(row.get('passage_review', {}).get('packets', []))
    if row['status'] != 'changed':
        return passages
    if not isinstance((prior or {}).get('text'), str) or not isinstance(row.get('text'), str):
        raise ValueError('Full source comparison unavailable')
    before, after = prior['text'].split('. '), row['text'].split('. ')
    old, new = [], []
    for tag, a, b, c, d in difflib.SequenceMatcher(None, before, after, autojunk=False).get_opcodes():
        if tag != 'equal':
            old.extend(before[a:b]); new.extend(after[c:d])
    passages.append({'id': row['source_id'] + ':unlocalized', 'old': '. '.join(old),
                     'new': '. '.join(new), 'sourceCoverage': 'complete-snapshot-delta'})
    return passages


def collect(args):
    previous = read_inbox(args.state, allow_sharded=args.sharded_storage) if args.state.exists() else None
    if previous is not None:
        validate_state(previous)
    mode = 'fixture' if args.responses else 'live'
    if previous and previous.get('mode') != mode:
        raise ValueError('Cannot mix synthetic and live evidence')
    args.out_dir.mkdir(parents=True, exist_ok=False)
    if not args.responses and not os.environ.get('FIRECRAWL_API_KEY'):
        state = previous or {'version': 1, 'mode': 'live', 'packets': [], 'latestValid': {}}
        state['generatedAt'] = L.utcnow()
        state['failures'] = [{'sourceId': s, 'reason': 'FIRECRAWL_API_KEY is not configured'} for s in R.DEFAULT_IDS]
        validate_state(state)
        archive = write_inbox(args.state, state, sharded=args.sharded_storage)
        capacity = report_storage(args.state, archive)
        atomic_json(args.out_dir / 'receipt.json', {'status': 'incomplete', 'requested': list(R.DEFAULT_IDS), 'examined': [], 'apiRequests': 0, 'storageCapacity': capacity})
        return 2
    cmd = [sys.executable, str(Path(__file__).with_name('run_firecrawl_pilot.py')), '--out-dir', str(args.out_dir / 'collection')]
    if previous and previous['latestValid']:
        prior = {'mode': mode, 'extractor': R.EXTRACTOR, 'results': list(previous['latestValid'].values())}
        atomic_json(args.out_dir / 'previous.json', prior)
        cmd += ['--previous', str(args.out_dir / 'previous.json')]
    if args.responses:
        cmd += ['--responses', str(args.responses), '--fixture']
    result = subprocess.run(cmd, capture_output=True, text=True)
    # The pilot's own failure lines name a class and a line, never a message; forward only
    # those, so the run log says what broke without echoing anything a source returned.
    for line in (result.stderr or '').splitlines():
        if line.startswith('Firecrawl pilot'):
            print(line, file=sys.stderr)
    path = args.out_dir / 'collection/report.json'
    if not path.exists():
        raise ValueError('Collector did not produce an examination report')
    report = json.loads(path.read_text())
    if [r['source_id'] for r in report['results']] != list(R.DEFAULT_IDS):
        raise ValueError('Collector source coverage differs from requested set')
    bank = json.loads((Path(L.LIB_ROOT) / 'question_bank.json').read_text())
    impacts = {}
    for row in report['results']:
        try:
            passages = change_passages(row, (previous or {}).get('latestValid', {}).get(row['source_id']))
            source_error = None
        except ValueError as exc:
            passages = row.get('passage_review', {}).get('packets', [])
            source_error = str(exc)
        links = {p['id']: [q['id'] for q in row.get('questions', [])] for p in passages}
        impact = scan_impacts(bank, passages, links)
        if source_error:
            impact['status'] = 'incomplete'
            impact['coverage']['errors'].append(source_error)
        impact['coverage']['sourceText'] = 'incomplete' if source_error else 'complete snapshot delta plus mapped passages'
        impact['questionSnapshots'] = {q['id']: q for q in bank['items']
                                      if any(c['questionId'] == q['id'] for c in impact['candidates'])}
        refs = {r['source']: r for p in passages for r in p.get('readings', [])}
        # Citation-derived reading paths stay visibly broader than exact passage mappings.
        for source in row.get('affects', []):
            refs.setdefault(source, {'source': source, 'quote': '', 'page': '', 'confidence': 'citation association'})
        impact['readings'] = []
        for source, ref in refs.items():
            file = (Path(L.LIB_ROOT) / source).resolve()
            if (not file.is_relative_to(Path(L.LIB_ROOT).resolve()) or not file.is_file() or
                    file.suffix not in ('.md', '.html')):
                impact['status'] = 'incomplete'
                impact['coverage']['errors'].append('Reading source unavailable: ' + source)
                continue
            impact['readings'].append({**ref, 'revision': hashlib.sha256(file.read_bytes()).hexdigest()})
        impacts[row['source_id']] = impact
    state = merge_observation(previous, report, impacts)
    if result.returncode not in (0, 1):
        state['failures'].append({'sourceId': 'collector', 'reason': 'Examination incomplete; inspect collection report'})
    validate_state(state)
    archive = write_inbox(args.state, state, sharded=args.sharded_storage)
    capacity = report_storage(args.state, archive)
    atomic_json(args.out_dir / 'receipt.json', {'status': 'incomplete' if state['failures'] else 'complete',
        'requested': list(R.DEFAULT_IDS), 'examined': [r['source_id'] for r in report['results'] if r['status'] != 'unable-to-check'],
        'apiRequests': 0 if args.responses else len(R.DEFAULT_IDS), 'pendingPackets': len(state['packets']), 'storageCapacity': capacity})
    brief = ['# Faculty source-change inbox', '', 'Potential impact only; faculty judgment required.', '', storage_message(capacity), '']
    for packet in state['packets']:
        brief += ['## ' + packet['sourceName'], packet['sourceUrl'], '']
        for c in packet['candidates']:
            brief += [f"### {c['questionId']} · {c['fieldPath']} · {c['kind']}",
                      L.sanitize_crawled_text(c['quote']), L.sanitize_crawled_text(c['reason']), '']
    (args.out_dir / 'faculty-brief.md').write_text('\n'.join(brief))
    return 2 if state['failures'] else 1 if len(state['packets']) > len((previous or {}).get('packets', [])) else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out-dir', type=Path, required=True)
    parser.add_argument('--state', type=Path, default=DEFAULT_STATE)
    parser.add_argument('--responses', type=Path, help='Offline synthetic responses; cannot update live history')
    parser.add_argument('--sharded-storage', action='store_true',
                        help='Write the new inbox format after the compatible reader is verified')
    args = parser.parse_args()
    try:
        return collect(args)
    except Exception as exc:
        # From Oct 19 to Nov 23, 2026 this branch failed the weekly job six times in a row
        # with no trace of why. Name the class and the line (never the message) in the log
        # and in the run receipt, which the workflow uploads as review evidence.
        where = L.failure_location(exc)
        print('Evidence collection incomplete (' + where + '); existing state must not be treated as current.',
              file=sys.stderr)
        try:
            if args.out_dir.is_dir() and not (args.out_dir / 'receipt.json').exists():
                atomic_json(args.out_dir / 'receipt.json', {'status': 'incomplete', 'failure': where,
                                                            'requested': list(R.DEFAULT_IDS)})
        except Exception:
            pass
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
