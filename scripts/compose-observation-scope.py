"""One reviewed main transition installs the diagnostic without publishing an image."""
import os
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
    if before != BASE:
        return False
    paths = subprocess.check_output([
        "git", "diff", "--no-renames", "--name-only", "-z", BASE, "HEAD", "--",
    ])
    return set(paths.split(b"\0")[:-1]) == FILES


if __name__ == "__main__":
    print("diagnostic=" + str(diagnostic_only(os.environ["PUSH_BEFORE"])).lower())
