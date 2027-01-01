"""Offline test of the collector's lossless inbox migration and rollback."""
from copy import deepcopy
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

BIN = Path(__file__).resolve().parents[2] / '13_Faculty_Resources/_automation/surveillance/bin'
sys.path.insert(0, str(BIN))
import evidence_storage as storage


def fixture():
    return {
        'version': 1, 'mode': 'live', 'generatedAt': '2026-12-28T00:00:00Z',
        'packets': [], 'latestValid': {}, 'failures': [],
        'mappingReceiptReconciliations': [{'before': 'old', 'after': 'new'}],
    }


class EvidenceArchive(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'inbox.json'
        self.parts = self.path.with_suffix('.json.parts')
        self.state = fixture()
        self.path.write_text(json.dumps(self.state), encoding='utf-8')

    def convert(self, target):
        return subprocess.run(
            [sys.executable, str(BIN / 'evidence_storage.py'), '--state', str(self.path),
             '--format', target], capture_output=True, text=True,
        )

    def test_offline_conversion_and_rollback_preserve_latest_state(self):
        result = self.convert('sharded')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.path.read_bytes()).get('storageVersion'), 2)
        self.assertEqual(storage.read_inbox(self.path), self.state)

        newer = deepcopy(self.state)
        newer['generatedAt'] = '2026-12-29T00:00:00Z'
        newer['futureAudit'] = {'value': ['new information', 'é😀']}
        storage.write_inbox(self.path, newer, sharded=True)

        result = self.convert('legacy')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(storage.decode_inbox(json.loads(self.path.read_bytes())), newer)
        self.assertFalse(list(self.parts.glob('*.part')))

    def test_overflow_uses_multiple_verified_parts_without_truncation(self):
        self.state['futureAudit'] = 'é😀' * 1_500_000 + random.Random(0).randbytes(1_050_000).hex()
        self.assertGreater(len(storage.serialized(self.state).encode()), 8_000_000)
        storage.write_inbox(self.path, self.state, sharded=True)
        manifest = self.path.read_bytes()
        parts = sorted(self.parts.glob('*.part'))
        self.assertGreater(len(parts), 1)
        self.assertTrue(all(p.stat().st_size <= 1_000_000 for p in parts))
        self.assertEqual(storage.read_inbox(self.path), self.state)

        result = self.convert('legacy')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Legacy evidence inbox exceeds', result.stderr)
        self.assertEqual(self.path.read_bytes(), manifest)
        self.assertEqual(storage.read_inbox(self.path), self.state)

        parts[0].unlink()
        with self.assertRaises(OSError):
            storage.read_inbox(self.path)

    def test_interrupted_manifest_swap_leaves_previous_archive_complete(self):
        storage.write_inbox(self.path, self.state, sharded=True)
        manifest_before = self.path.read_bytes()
        parts_before = sorted(self.parts.iterdir())
        next_state = {**self.state, 'futureAudit': 'new record'}
        original_replace = Path.replace

        def fail_at_manifest(path, target):
            if target == self.path:
                raise OSError('interrupted write')
            return original_replace(path, target)

        with patch.object(Path, 'replace', fail_at_manifest):
            with self.assertRaisesRegex(OSError, 'interrupted'):
                storage.write_inbox(self.path, next_state, sharded=True)
        self.assertEqual(self.path.read_bytes(), manifest_before)
        self.assertEqual(sorted(self.parts.iterdir()), parts_before)
        self.assertEqual(storage.read_inbox(self.path), self.state)

    def test_disabled_writer_stops_before_collecting_from_a_sharded_inbox(self):
        storage.write_inbox(self.path, self.state, sharded=True)
        manifest = self.path.read_bytes()
        out_dir = self.path.parent / 'run'
        result = subprocess.run(
            [sys.executable, str(BIN / 'run_firecrawl_review.py'), '--state', str(self.path),
             '--out-dir', str(out_dir)], capture_output=True, text=True,
            env={**os.environ, 'FIRECRAWL_API_KEY': ''},
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn('existing state must not be treated as current', result.stderr)
        self.assertFalse(out_dir.exists())
        self.assertEqual(self.path.read_bytes(), manifest)
        self.assertEqual(storage.read_inbox(self.path), self.state)

    def test_collector_finishes_the_same_offline_run_that_overflows_legacy_storage(self):
        from lib_surveillance import load_registry
        from passage_review import load_config
        from run_firecrawl_pilot import DEFAULT_IDS
        from simulate_firecrawl_passages import fixture_markdown

        self.state.update(mode='fixture', futureAudit='é' * 3_999_500)
        storage.write_inbox(self.path, self.state)
        original = self.path.read_bytes()
        sources = {row['id']: row for row in load_registry()['sources']}
        responses = self.path.parent / 'responses.json'
        responses.write_text(json.dumps({
            key: {'success': True, 'data': {
                'markdown': (fixture_markdown(load_config()) if key == 'clozapine-rems'
                             else f'Synthetic source page for {key}. ' * 35),
                'metadata': {'url': sources[key]['url'], 'sourceURL': sources[key]['url'],
                             'statusCode': 200},
            }} for key in DEFAULT_IDS
        }), encoding='utf-8')

        base = [sys.executable, str(BIN / 'run_firecrawl_review.py'), '--state', str(self.path),
                '--responses', str(responses)]
        legacy = subprocess.run([*base, '--out-dir', str(self.path.parent / 'legacy')],
                                capture_output=True, text=True)
        self.assertEqual(legacy.returncode, 2, legacy.stderr)
        self.assertIn('in write_inbox', legacy.stderr)
        self.assertEqual(self.path.read_bytes(), original)
        archived_run = self.path.parent / 'archived-run'
        sharded = subprocess.run([*base, '--sharded-storage', '--out-dir', str(archived_run)],
                                 capture_output=True, text=True)
        self.assertEqual(sharded.returncode, 0, sharded.stderr)
        receipt = json.loads((archived_run / 'receipt.json').read_bytes())
        self.assertEqual(receipt['status'], 'complete')
        self.assertEqual(receipt['apiRequests'], 0)
        self.assertGreater(receipt['storageCapacity']['logicalBytes'], 8_000_000)
        saved = storage.read_inbox(self.path)
        self.assertEqual(saved['futureAudit'], self.state['futureAudit'])
        self.assertEqual(list(saved['latestValid']), list(DEFAULT_IDS))


if __name__ == '__main__':
    unittest.main()
