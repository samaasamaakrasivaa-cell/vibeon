"""Manual Delivery preflight. Compare bytes only. No configuration is returned."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys


DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
PROBE = r'''
import hashlib
import os
import stat

def observe():
    directory = os.open("/", os.O_DIRECTORY | os.O_RDONLY)
    for part in ("opt", "vibeon", "deploy"):
        child = os.open(part, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
        os.close(directory)
        directory = child
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOATIME
    fd = os.open("docker-compose.prod.yml", flags, dir_fd=directory)
    os.close(directory)
    with os.fdopen(fd, "rb") as stream:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_size > 1048576:
            return "unavailable"
        data = stream.read(1048577)
        after = os.fstat(fd)
        if before.st_ctime_ns != after.st_ctime_ns or len(data) != before.st_size:
            return "unavailable"
    if not data:
        return "empty"
    return variants.get(hashlib.sha256(data).hexdigest(), "different")

try:
    print(observe())
except (OSError, ValueError):
    print("unavailable")
'''


def reference(deploy):
    data = (deploy / "docker-compose.prod.yml").read_bytes()
    expected = json.loads((deploy / "release-policy.json").read_text())["compose_sha256"]
    if not data or hashlib.sha256(data).hexdigest() != expected:
        raise ValueError("untrusted reference")
    # A classification never authorizes release. Only the exact digest is accepted by CD.
    variants = {expected: "exact"}
    lf = data.replace(b"\r\n", b"\n")
    for ending, label in [(lf, "line_endings"), (lf.replace(b"\n", b"\r\n"), "line_endings")]:
        for candidate, category in [(ending, label), (ending.rstrip(b"\r\n"), "final_newline"),
                                    (ending + b"\n", "final_newline"), (b"\xef\xbb\xbf" + ending, "bom")]:
            variants.setdefault(hashlib.sha256(candidate).hexdigest(), category)
    return variants


def inspect(config):
    variants = reference(DEPLOY)
    program = "variants = " + repr(variants) + "\n" + PROBE
    result = subprocess.run(
        ["ssh", "-F", config, "srv", "python3 -I -B -"],
        input=program.encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30,
    )
    if result.returncode == 0:
        for category in {*variants.values(), "empty", "different"}:
            if result.stdout == (category + "\n").encode():
                return category
    return "unavailable"


if __name__ == "__main__":
    try:
        status = inspect(sys.argv[1])
    except (OSError, ValueError, KeyError, TypeError, IndexError, subprocess.SubprocessError):
        status = "unavailable"
    print("Compose observation: " + status)
    sys.exit(int(status == "unavailable"))
