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

    def check(self, expected, pair="unknown"):
        result = subprocess.run([sys.executable, "-I", "-B", "-"], input=("reference_bytes = " + repr(self.data) + "\n" + self.source).encode(),
                                capture_output=True, timeout=5, check=True)
        if expected == "unavailable":
            self.assertEqual(result.stdout, b"unavailable\n")
        else:
            self.assertRegex(result.stdout.decode(), rf"^{expected}\|(before|between|after)\|{pair}\n$")
        self.assertEqual(result.stderr, b"")

    def test_exact_and_drift(self):
        self.check("exact")
        for data, category in [(self.data.replace(b"\n", b"\r\n"), "line_endings"),
                               (self.data.rstrip(), "final_newline"), (b"\xef\xbb\xbf" + self.data, "bom"),
                               (b"private fixture", "other,other.other,other.service"), (b"", "empty"), (b"x" * 1048577, "unavailable")]:
            self.file.write_bytes(data)
            self.check(category)
            self.assertEqual(self.file.read_bytes(), data)

    def test_backup_metadata(self):
        folder = self.deploy / "backups/releases/20200101T010000Z-0123456789ab-01234567"
        folder.mkdir(parents=True)
        for name in ("database.dump", "uploads.tar.gz", "verified.json"):
            (folder / name).write_bytes(b"fixture")
        self.check("exact", "old")
        (folder / "uploads.tar.gz").write_bytes(b"")
        self.check("exact", "incomplete")

    def test_missing_and_symlink(self):
        self.file.unlink()
        self.check("unavailable")
        self.file.symlink_to(self.deploy / "release-policy.json")
        self.check("unavailable")

    def test_untrusted_reference(self):
        self.file.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            probe["reference"](self.deploy)

    def test_drift(self):
        scope = {}
        exec(probe["PROBE"].split("def observe():")[0], scope)
        classify = scope["classify"]
        app = b"services:\n  app:\n    image: test\n"
        self.assertEqual(classify(app, app + b"# note\n"), "comments_or_spacing")
        self.assertEqual(classify(app, app.replace(b"test", b"private")), "app.image")
        self.assertEqual(classify(app, app + b"    private-key: private-value\n"), "app.other")
        self.assertEqual(classify(app, app + b"    mem_limit: 5g\n"), "app.mem_limit")
        self.assertEqual(classify(app, app + b"    environment:\n      PRIVATE: value\n"), "app.environment")

    def test_exact_rotation(self):
        scope = {}
        exec(probe["PROBE"].split("def observe():")[0], scope)
        base = b"services:" + b"".join(b"\n  " + name + b":\n    image: postgres:16-alpine\n    restart: unless-stopped\n    mem_limit: 512m\n" for name in (b"db", b"backup")) + b"\n"
        block = next(scope["log_blocks"]())
        for pos, anchor in [(0, b""), (2, b"    image: postgres:16-alpine\n    restart: unless-stopped\n")]:
            actual = base
            for service in (b"db", b"backup"):
                prefix = b"\n  " + service + b":\n" + anchor
                actual = actual.replace(prefix, prefix + block)
            self.assertEqual(scope["rotation"](base, actual), f"rotation.{pos}.0.{pos}.0")
            for changed in (actual + b"# other\n", actual.replace(block, b"", 1),
                            actual.replace(b"10m", b"unbounded"), actual.replace(block, block * 2),
                            actual.replace(b"512m", b"511m")):
                self.assertIsNone(scope["rotation"](base, changed))

    def test_transport(self):
        with patch.object(subprocess, "run") as run:
            for body, code, expected in [(b"rotation.2.0.2.0|between|old\n", 0, "rotation.2.0.2.0|between|old"), (b"exact|before|recent\n", 0, "exact|before|recent"), (b"exact\n", 1, "unavailable"),
                                         (b"private fixture\n", 0, "unavailable"),
                                         (b"exact\nextra\n", 0, "unavailable")]:
                run.return_value = subprocess.CompletedProcess([], code, body)
                self.assertEqual(probe["inspect"]("fixture"), expected)
            self.assertEqual(run.call_args.args[0], ["ssh", "-F", "fixture", "srv", "python3 -I -B -"])


if __name__ == "__main__":
    unittest.main()
