"""Manual Delivery preflight. Compare bytes only. No configuration is returned."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys


DEPLOY = Path(__file__).resolve().parents[1] / "deploy"
PROBE = r'''
import hashlib
import os
import stat

import datetime
import difflib
import re

def backup(directory):
    flags = os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW | os.O_NOATIME
    try:
        for part in ("backups", "releases"):
            directory = os.open(part, flags, dir_fd=directory)
        for name in sorted(os.listdir(directory), reverse=True):
            if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}-[0-9a-f]{8}", name):
                continue
            entry = os.open(name, flags, dir_fd=directory)
            try:
                for file in ("verified.json", "database.dump", "uploads.tar.gz"):
                    s = os.stat(file, dir_fd=entry, follow_symlinks=False)
                    if not stat.S_ISREG(s.st_mode) or not s.st_size:
                        return "incomplete"
                captured = datetime.datetime.strptime(name[:16], "%Y%m%dT%H%M%SZ")
                age = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None) - captured
                return "recent" if 0 <= age.total_seconds() < 86400 else "old"
            except FileNotFoundError:
                continue
            finally:
                os.close(entry)
        return "missing"
    except (OSError, ValueError):
        return "unknown"

def classify(expected, actual):
    if len(actual) > 65536:
        return "unclassified"
    def lines(blob):
        return [line for line in blob.decode("utf-8-sig").splitlines()
                if line.strip() and not line.lstrip().startswith("#")]
    left, right = lines(expected), lines(actual)
    if left == right:
        return "comments_or_spacing"
    if len(right) > 512:
        return "unclassified"
    sections = set()
    for data, peer in [(left, right), (right, left)]:
        section = service = field = "other"
        unchanged = set()
        for start, _, size in difflib.SequenceMatcher(None, data, peer, autojunk=False).get_matching_blocks():
            unchanged.update(range(start, start + size))
        for index, line in enumerate(data):
            key = line.strip().partition(":")[0]
            indent = len(line) - len(line.lstrip())
            if indent == 0:
                section = key if key in ("services", "networks", "volumes") else "other"
                service = field = "other"
            elif indent == 2:
                service = key if key in ("app", "db", "backup", "caddy") else "other"
                field = "service"
            elif indent == 4:
                field = key if key in ("build", "image", "restart", "env_file", "environment",
                    "depends_on", "volumes", "ports", "networks", "mem_limit", "healthcheck",
                    "entrypoint", "profiles", "command", "logging", "labels", "deploy") else "other"
            if index not in unchanged:
                sections.add(service + "." + field if section == "services" else section)
    if len(sections) > 8:
        return "multiple"
    return ",".join(sorted(sections)) or "unclassified"


def observe():
    directory = os.open("/", os.O_DIRECTORY | os.O_RDONLY)
    for part in ("opt", "vibeon", "deploy"):
        child = os.open(part, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW, dir_fd=directory)
        os.close(directory)
        directory = child
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOATIME
    fd = os.open("docker-compose.prod.yml", flags, dir_fd=directory)
    pair = backup(directory)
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
        result = "empty"
    else:
        result = variants.get(hashlib.sha256(data).hexdigest(), "different")
    if result == "different":
        result = classify(reference_bytes, data)
    stamp = datetime.datetime.fromtimestamp(before.st_mtime, datetime.timezone.utc).replace(tzinfo=None)
    period = "before" if stamp < datetime.datetime(2026, 12, 20, 9, 35, 27) else (
        "between" if stamp <= datetime.datetime(2026, 12, 20, 10, 9, 31) else "after")
    return result + "|" + period + "|" + pair

try:
    print(observe())
except (OSError, ValueError, OverflowError):
    print("unavailable")
'''


def reference(deploy, data=None):
    if data is None:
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
    data = (DEPLOY / "docker-compose.prod.yml").read_bytes()
    variants = reference(DEPLOY, data)
    program = "variants = " + repr(variants) + "\n" + "reference_bytes = " + repr(data) + "\n" + PROBE
    result = subprocess.run(
        ["ssh", "-F", config, "srv", "python3 -I -B -"],
        input=program.encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30,
    )
    if result.returncode or len(result.stdout) > 400:
        return "unavailable"
    field = (r"(?:app|db|backup|caddy|other)\.(?:build|image|restart|env_file|environment|depends_on|"
             r"volumes|ports|networks|mem_limit|healthcheck|entrypoint|profiles|command|logging|labels|deploy|other|service)")
    part = rf"(?:{field}|other|networks|volumes)"
    category = rf"(?:empty|exact|line_endings|final_newline|bom|comments_or_spacing|multiple|unclassified|{part}(?:,{part}){{0,7}})"
    report = result.stdout.decode("ascii", errors="replace")
    if re.fullmatch(category + r"\|(before|between|after)\|(old|recent|missing|incomplete|unknown)\n", report):
        return report.rstrip()
    return "unavailable"


if __name__ == "__main__":
    try:
        status = inspect(sys.argv[1])
    except (OSError, ValueError, KeyError, TypeError, IndexError, subprocess.SubprocessError):
        status = "unavailable"
    print("Compose observation: " + status)
    sys.exit(int(status == "unavailable"))
