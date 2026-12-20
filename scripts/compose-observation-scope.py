"""One reviewed main transition installs the diagnostic without publishing an image."""
import os
import re
import subprocess


BASE = "4f26c8a89d7486f0048ddb5b040ef9c06bd07a8a"
FILES = {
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
