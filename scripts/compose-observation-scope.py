"""One reviewed main transition synchronizes the Compose reference before backup without publishing an image."""
import os
import re
import subprocess


BASE = "a81cf60c76936176be46de4605a77710125cfba2"
FILES = {
    b"deploy/docker-compose.prod.yml",
    b"deploy/release-policy.json",
    b"docs/CD-01-delivery.md",
    b"scripts/compose-observation-scope.py",
    b"scripts/run-delivery.py",
    b"scripts/test-delivery-plan.py",
    b"scripts/test-release-capacity.py",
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
