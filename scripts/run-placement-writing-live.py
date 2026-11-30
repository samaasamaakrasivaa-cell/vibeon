"""Run the synthetic Writing benchmark with the live application's model settings."""

import hashlib
import json
import re
import runpy
import shlex
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parent.parent
PROMPTS = tuple(f"prompts/placement-writing{name}.md" for name in ("", "-review", "-pilot", "-proofread", "-resolve"))


def main():
    bundle, output = map(Path, sys.argv[1:3])
    suite = sys.argv[3] if len(sys.argv) > 3 else "core"
    case_count = {"core": 8, "calibration": 4, "pairs": 8}.get(suite)
    if case_count is None:
        raise SystemExit("Unknown Writing evaluation suite.")
    delivery = runpy.run_path(str(ROOT / "scripts/run-delivery.py"))
    with TemporaryDirectory(prefix="vibeon-writing-eval-") as directory:
        connection = delivery["Connection"](Path(directory) / "ssh")
        version = connection.run(
            "docker exec vibeon-app-1 node -p process.env.APP_VERSION",
            "writing_eval_version_unavailable",
        ).decode().strip()
        if not re.fullmatch(r"[0-9a-f]{40}", version):
            raise SystemExit("Live app returned an invalid revision.")
        for path in PROMPTS:
            live = connection.run(
                shlex.join(["docker", "exec", "-w", "/app", "vibeon-app-1", "sha256sum", path]),
                "writing_eval_prompt_unavailable",
            ).decode().split()[0]
            expected = hashlib.sha256((ROOT / path).read_bytes()).hexdigest()
            if live != expected:
                raise SystemExit(f"Active prompt differs from the benchmark checkout: {path}")
        remote = shlex.join([
            "docker", "exec", "-i", "-w", "/app", "-e", "PLACEMENT_WRITING_EVAL=1",
            "-e", f"PLACEMENT_WRITING_EVAL_SUITE={suite}", "vibeon-app-1", "timeout", "900", "node", "-",
        ])
        try:
            result = subprocess.run(connection.ssh_args(remote), input=bundle.read_bytes(),
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=930,
                                    env=delivery["child_environment"]())
            stdout, exit_code = result.stdout, result.returncode
        except subprocess.TimeoutExpired as error:
            stdout, exit_code = error.stdout or b"", 124
        result_lines = stdout.decode(errors="replace").splitlines()
        if exit_code == 124 and result_lines and not stdout.endswith(b"\n"):
            result_lines.pop()
        rows = [json.loads(line) for line in result_lines if line.startswith("{")]
        results = []
        for row in rows:
            pilot = row["pilot"]
            assessment = pilot.get("result")
            complete = assessment is not None and not assessment["problems"]
            passed = complete and not row["regressions"]
            results.append((complete, passed))
            attempts = ", ".join(
                f"{attempt['stage']}#{attempt['attempt']} {attempt['ms']}ms"
                + (" (failed)" if "error" in attempt else "")
                for attempt in row["attempts"]
            )
            variant = f" {row['variant']}" if row.get("variant") else ""
            print(f"{row['task']}{variant} #{row['repetition']}: {'checks passed' if passed else 'review'} [{attempts}]")
        contract_count = sum(complete for complete, _ in results)
        passed_count = sum(passed for _, passed in results)
        output.write_text(json.dumps({
            "liveRevision": version, "suite": suite, "exitCode": exit_code,
            "counts": {"expected": case_count, "emitted": len(rows), "contractPassed": contract_count, "checksPassed": passed_count},
            "cases": rows,
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"Live revision {version}; completed comparisons: {len(rows)}.")
        print(f"Contract: {contract_count}/{case_count}. Contract and regression checks: {passed_count}/{case_count}.")
        if len(rows) != case_count:
            print(f"Expected {case_count} comparisons. Check provider availability and the run timeout.")
        return 0 if len(rows) == passed_count == case_count and exit_code == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
