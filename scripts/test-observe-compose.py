import hashlib
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


probe = runpy.run_path(str(Path(__file__).with_name("observe-compose.py")))


class DiagnosticScope(unittest.TestCase):
    def test_exact_transition_only(self):
        scope = runpy.run_path(str(Path(__file__).with_name("compose-observation-scope.py")))
        base, files = scope["BASE"], scope["FILES"]
        check = scope["diagnostic_only"]
        with patch.object(subprocess, "check_output") as diff:
            diff.return_value = b"".join(path + b"\0" for path in files)
            self.assertTrue(check(base))
            self.assertFalse(check("a" * 40))
            diff.return_value += b"src/lib/homework.ts\0"
            self.assertFalse(check(base))
            diff.return_value = b"src/lib/homework.ts\0"
            self.assertFalse(check(base))
            diff.return_value = b"scripts/observe-compose.py\0"
            self.assertFalse(check(base))
            diff.side_effect = subprocess.CalledProcessError(1, "git")
            with self.assertRaises(subprocess.CalledProcessError):
                check(base)


class ComposeObservation(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.deploy = self.root / "opt/vibeon/deploy"
        self.deploy.mkdir(parents=True)
        self.file = self.deploy / "docker-compose.prod.yml"
        self.data = b"services:\n  synthetic: {}\n"
        self.file.write_bytes(self.data)
        (self.deploy / "release-policy.json").write_text(json.dumps({
            "compose_sha256": hashlib.sha256(self.data).hexdigest(),
        }))
        variants = probe["reference"](self.deploy)
        self.source = "variants = " + repr(variants) + "\n" + probe["PROBE"].replace(
            'os.open("/",', 'os.open(' + repr(str(self.root)) + ',')
        self.assertNotIn("synthetic", self.source)

    def check(self, expected):
        result = subprocess.run([sys.executable, "-I", "-B", "-"], input=self.source.encode(),
                                capture_output=True, timeout=5, check=True)
        self.assertEqual(result.stdout, (expected + "\n").encode())
        self.assertEqual(result.stderr, b"")

    def test_exact_and_drift(self):
        self.check("exact")
        for data, category in [(self.data.replace(b"\n", b"\r\n"), "line_endings"),
                               (self.data.rstrip(), "final_newline"), (b"\xef\xbb\xbf" + self.data, "bom"),
                               (b"private fixture", "different"), (b"", "empty"), (b"x" * 1048577, "unavailable")]:
            self.file.write_bytes(data)
            self.check(category)
            self.assertEqual(self.file.read_bytes(), data)

    def test_missing_and_symlink(self):
        self.file.unlink()
        self.check("unavailable")
        self.file.symlink_to(self.deploy / "release-policy.json")
        self.check("unavailable")

    def test_untrusted_reference(self):
        self.file.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            probe["reference"](self.deploy)

    def test_transport(self):
        with patch.object(subprocess, "run") as run:
            for body, code, expected in [(b"exact\n", 0, "exact"), (b"exact\n", 1, "unavailable"),
                                         (b"private fixture\n", 0, "unavailable"),
                                         (b"exact\nextra\n", 0, "unavailable")]:
                run.return_value = subprocess.CompletedProcess([], code, body)
                self.assertEqual(probe["inspect"]("fixture"), expected)
            self.assertEqual(run.call_args.args[0], ["ssh", "-F", "fixture", "srv", "python3 -I -B -"])


if __name__ == "__main__":
    unittest.main()
