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
PROMPTS = tuple(f"prompts/placement-writing{name}.md" for name in ("", "-review", "-pilot"))


def main():
    bundle, output = map(Path, sys.argv[1:])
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
            "vibeon-app-1", "timeout", "900", "node", "-",
        ])
        result = subprocess.run(connection.ssh_args(remote), input=bundle.read_bytes(),
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=930,
                                env=delivery["child_environment"]())
        result_lines = result.stdout.decode().splitlines()
        rows = [json.loads(line) for line in result_lines if line.startswith("{")]
        output.write_text(json.dumps({"liveRevision": version, "exitCode": result.returncode, "cases": rows},
                                     ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"Live revision {version}; completed comparisons: {len(rows)}.")
        for row in rows:
            pilot = row["pilot"]
            problems = pilot.get("result", {}).get("problems", [])
            problem_count = len(problems) + len(row["regressions"]) + int("error" in pilot)
            print(f"{row['task']} #{row['repetition']}: {'review' if problem_count else 'checks passed'}")
        if len(rows) != 8:
            print("The run did not emit all eight comparisons. Check provider availability and the run timeout.")
        return 0 if len(rows) == 8 and result.returncode == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
