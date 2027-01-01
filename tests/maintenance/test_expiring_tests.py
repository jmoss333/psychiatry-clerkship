"""bin/expiring_tests.py keeps its promises: an unreadable run is never a pass, and a test that is
only sensitive to the shifted clock is never reported as about to expire."""

import importlib.util
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
SCRIPT = REPO / "bin" / "expiring_tests.py"
spec = importlib.util.spec_from_file_location("expiring_tests", SCRIPT)
expiring = importlib.util.module_from_spec(spec)
spec.loader.exec_module(expiring)


class ExpiringTests(unittest.TestCase):
    def run_main(self, suites):
        with mock.patch.object(expiring, "SUITES", suites), mock.patch.object(sys, "argv", ["expiring_tests.py"]):
            return expiring.main()

    def test_self_test_passes(self):
        done = subprocess.run([sys.executable, str(SCRIPT), "--self-test"], capture_output=True, text=True)
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_exit_codes(self):
        test = {("f", "t")}

        def clean(days, only=None):
            return expiring.Run(set(), test)

        def dated(days, only=None):
            return expiring.Run(test, set()) if days > 20 else clean(days)

        def touchy(days, only=None):
            return expiring.Run(test, set())

        def unreadable(days, only=None):
            raise expiring.CouldNotCheck("no output")

        self.assertEqual(self.run_main({"a": clean, "b": touchy}), 0)
        self.assertEqual(self.run_main({"a": clean, "b": dated}), 1)
        self.assertEqual(self.run_main({"a": dated, "b": unreadable}), 2)

        def garbled(days, only=None):
            return expiring.parse_gates('{"type": "st', 0)

        self.assertEqual(self.run_main({"a": garbled, "b": dated}), 2)

    def test_the_clock_shift_keeps_date_functions_off_the_enumerable_list(self):
        # Playwright copies a Date's enumerable own properties onto its frozen clock, so an enumerable
        # `now` would undo page.clock in every test that freezes time (64 false alarms, 2027-01-01).
        source = (REPO / "bin" / "clock_ahead.mjs").read_text(encoding="utf-8")
        shift = source[source.index("function shift("):source.index("if (DAYS) {")]
        code = shift + """
          const real = Date; shift(60 * 86400000);
          const ahead = Math.round((Date.now() - real.now()) / 86400000);
          console.log(JSON.stringify([ahead, Object.keys(Date), new Date(0).getTime(), new Date() instanceof Date,
            typeof Date(), Date.UTC(2027, 0, 1) === real.UTC(2027, 0, 1)]));"""
        done = subprocess.run(["node", "-e", code], capture_output=True, text=True)
        self.assertEqual(done.stdout.strip(), '[60,[],0,true,"string",true]', done.stderr)


if __name__ == "__main__":
    unittest.main()
