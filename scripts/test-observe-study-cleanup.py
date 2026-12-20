from datetime import datetime, timedelta, timezone
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock

probe = runpy.run_path(str(Path(__file__).with_name("observe-study-cleanup.py")))
now = datetime.now(timezone.utc)


def stamp(minutes):
    return (now - timedelta(minutes=minutes)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class Observation(unittest.TestCase):
    def check(self, log, *, start=15, changed=False):
        sha = "a" * 40
        info = "f" * 64 + " true " + stamp(start) + " " + sha
        run = Mock(side_effect=[info, log, info if not changed else "new"])
        return probe["observe"](run)

    def test_only_latest_utc_and_sha(self):
        mark = "[study] history_cleanup_completed "
        self.assertEqual(self.check("other\n" + mark + stamp(5) + "\n" + mark + stamp(1) + "\nprivate"),
                         "a" * 40 + " " + stamp(1))

    def test_skip_error_expiry_restart_and_contamination(self):
        mark = "[study] history_cleanup_completed "
        good = mark + stamp(2)
        for log in ["", "[study] history_cleanup_failed", "extra " + good, good + " extra",
                    mark + stamp(16), mark + stamp(-5)]:
            self.assertIsNone(self.check(log))
        self.assertIsNone(self.check(good, changed=True))
        self.assertIsNone(self.check(mark + stamp(71), start=80))


if __name__ == "__main__":
    unittest.main()
