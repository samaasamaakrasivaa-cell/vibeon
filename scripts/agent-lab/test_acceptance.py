"""Release-to-lab handoff tests. No SSH connection, Docker or real release."""
from contextlib import redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import unittest
from unittest.mock import patch

from test_image_lab import ENV, IMAGE, RELEASE, SHA, metadata
import image_lab as lab

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("delivery_test", ROOT / "scripts/run-delivery.py")
delivery = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = delivery
spec.loader.exec_module(delivery)
REPORT = dict(status="released", image=IMAGE, sha=SHA, completed_phases=["c"*40, SHA])
CI = (ROOT / ".github/workflows/ci.yml").read_text()


class Acceptance(unittest.TestCase):
    def publish(self, report):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "out"
            with patch.dict(os.environ, {**ENV, "GITHUB_OUTPUT": str(output)}, clear=True), \
                    patch.object(sys, "argv", ["driver", "--candidate-image", IMAGE]), \
                    patch.object(delivery, "committed_file", side_effect=lambda _, path: (ROOT / path).read_bytes()), \
                    patch.object(delivery, "deliver", return_value=report), redirect_stdout(io.StringIO()) as log:
                code = delivery.main()
            return code, output.read_text() if output.exists() else "", log.getvalue()

    def test_verified_release(self):
        code, output, _ = self.publish(REPORT | {"extra": "omitted"})
        self.assertEqual(code, 0)
        self.assertEqual(len(output.splitlines()), 1)
        self.assertTrue(output.startswith("receipt="))
        self.assertEqual(json.loads(output.split("=", 1)[1]), RELEASE)
        sha, run, digest = lab.authorize(ENV, json.loads(output.split("=", 1)[1]))
        self.assertEqual((sha, run, lab.exact(metadata(), sha, digest)), (SHA, "23.2", IMAGE))

    def test_no_release_no_receipt(self):
        for status in ["disabled", "already_current", "storage_maintained", "unknown",
                       "blocked", "rolled_back", "unchanged"]:
            with self.subTest(status=status):
                code, output, _ = self.publish(REPORT | {"status": status, "maintenance_revision": SHA})
                self.assertEqual(output, "")
                self.assertEqual(code, int(status not in ("disabled", "already_current", "storage_maintained")))

    def test_provenance_error_preserves_release(self):
        for change in [dict(sha="c"*40), dict(image="sha256:"+"e"*64), dict(image="bad\nkey=value"),
                       dict(completed_phases=[]), dict(completed_phases=["e"*40])]:
            with self.subTest(change=change):
                code, output, log = self.publish(REPORT | change)
                self.assertEqual((code, output), (0, ""))
                self.assertIn("::error::Release completed", log)

    def test_no_docker_after_substitution(self):
        other = metadata() | {"Id": "sha256:"+"f"*64}
        with patch.dict(os.environ, ENV, clear=True), patch.object(sys, "argv", ["lab", "pair", "--released"]), \
                patch.object(sys, "stdin", io.TextIOWrapper(io.BytesIO(json.dumps(RELEASE).encode()))), \
                patch.object(lab.os, "getuid", return_value=1000), \
                patch.object(lab, "command", side_effect=[SHA.encode(), b""]), \
                patch.object(lab, "docker", side_effect=[b"default", b"unix:///var/run/docker.sock",
                                                        json.dumps([other]).encode()]) as client, \
                patch.object(lab, "scenario") as scenario, self.assertRaises(RuntimeError):
            try:
                lab.main()
            finally:
                self.assertEqual(client.call_count, 3)
                scenario.assert_not_called()

    def test_failed_scenario_still_checks_cleanup(self):
        from contextlib import nullcontext
        with patch.object(lab, "container", return_value=nullcontext("allocated")), \
                patch.object(lab, "inspect", return_value={}), patch.object(lab, "owned"), \
                patch.object(lab, "docker", return_value=b"") as docker, patch.object(lab, "report") as report:
            with self.assertRaisesRegex(ValueError, "scenario"):
                with lab.unit("run.demo", "none"):
                    raise ValueError("scenario")
            docker.assert_called_once_with("ps", "-aq", "--filter", "label=io.vibeon.lab=run.demo")
            report.assert_called_once_with("removed run.demo")
            report.reset_mock()
            docker.return_value = b"leftover"
            with self.assertRaises(RuntimeError):
                with lab.unit("run.demo", "none"):
                    pass
            report.assert_not_called()

    def test_workflow_and_failure_boundary(self):
        steps = CI.split("      - name: Check the released image in disposable labs\n")[1]
        acceptance, failure = steps.split("      - name: Flag acceptance failure", 1)
        for guard in ["success()", "steps.publish.outcome == 'success'", "steps.publish.outputs.receipt != ''",
                      "github.event_name == 'push'", "github.ref == 'refs/heads/main'", "continue-on-error: true"]:
            self.assertIn(guard, acceptance)
        self.assertIn("steps.acceptance.outcome == 'failure'", failure)
        self.assertIn("::error", failure)
        for forbidden in ["secrets.", "SSH_", "run-delivery.py", "release-apply", "docker push"]:
            self.assertNotIn(forbidden, steps)
        script = textwrap.dedent(acceptance.split("run: |\n")[1])
        self.assertIn('python3 -B scripts/agent-lab/image_lab.py "$mode" --released', script)
        script = script.replace("python3 -B scripts/agent-lab/image_lab.py", "synthetic_image_lab")
        # Run the exact shell loop against a synthetic command that fails on demo.
        with tempfile.TemporaryDirectory() as tmp:
            summary = Path(tmp) / "summary"
            env = dict(PATH="/usr/bin:/bin", RECEIPT=json.dumps(RELEASE), GITHUB_STEP_SUMMARY=str(summary))
            stub = 'synthetic_image_lab() { [[ "$2" == --released && "$(cat)" == "$RECEIPT" ]] || exit 2; echo "$1"; [[ "$1" != "$STOP_MODE" ]]; }\n'
            result = subprocess.run(["bash", "-c", stub+script], capture_output=True, text=True, env=env | {"STOP_MODE": "demo"})
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout.splitlines(), ["pair", "demo"])
            self.assertIn("pair passed", summary.read_text())
            self.assertNotIn("demo passed", summary.read_text())
            result = subprocess.run(["bash", "-c", stub+script], capture_output=True, text=True,
                                    env=env | {"STOP_MODE": ""}, check=True)
            self.assertEqual(result.stdout.splitlines(), ["pair", "demo", "finance"])
            self.assertIn("finance passed", summary.read_text())


if __name__ == "__main__":
    unittest.main()
