"""One reviewed main transition installs the diagnostic without publishing an image."""
import os
import re
import subprocess


BASE = "7f7dd4e6f02731ec6d0862250dae19efa3d0d8f6"
FILES = {
    b".github/workflows/ci.yml",
    b".github/workflows/delivery-preflight.yml",
    b"docs/RELEASE_RUNBOOK.md",
    b"scripts/compose-observation-scope.py",
    b"scripts/observe-compose.py",
    b"scripts/test-observe-compose.py",
}


def diagnostic_only(before):
    if not re.fullmatch(r"[a-f0-9]{40}", before):
        raise ValueError("Invalid push base")
    paths = subprocess.check_output([
        "git", "diff", "--no-renames", "--name-only", "-z", before, "HEAD", "--",
    ])
    if set(paths.split(b"\0")[:-1]) != FILES:
        return False
    if before != BASE:
        raise ValueError("Diagnostic base changed. Recheck before any privileged step.")
    return True


if __name__ == "__main__":
    print("diagnostic=" + str(diagnostic_only(os.environ["PUSH_BEFORE"])).lower())
