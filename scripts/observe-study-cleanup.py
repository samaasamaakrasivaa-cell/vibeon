"""Read-only server probe. Never forward a Docker log line to the runner."""
from datetime import datetime, timedelta, timezone
import re
import subprocess
import sys

STAMP = r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}"
MARK = re.compile(r"\[study\] history_cleanup_completed (" + STAMP + r"\.[0-9]{3}Z)")
FORMAT = '{{.Id}} {{.State.Running}} {{.State.StartedAt}} {{index .Config.Labels "org.opencontainers.image.revision"}}'
INSPECT = ("inspect", "--type", "container", "--format", FORMAT, "vibeon-app-1")


def docker(*args):
    return subprocess.check_output(["docker", *args], stderr=subprocess.DEVNULL,
                                   timeout=10).decode("utf-8", "replace")


def utc(value):
    return datetime.fromisoformat(value[:19] + "." + value[20:-1][:6].ljust(6, "0") + "+00:00")


def observe(run=docker):
    before = run(*INSPECT).strip()
    match = re.fullmatch(r"([a-f0-9]{64}) true (" + STAMP + r"\.[0-9]{1,9}Z) ([a-f0-9]{40})", before)
    if not match:
        return
    container, started, sha = match.groups()
    lines = run("logs", "--since", "70m", "--tail", "2000", container)
    if run(*INSPECT).strip() != before:
        return
    now = datetime.now(timezone.utc)
    for line in reversed(lines.split("\n")):
        mark = MARK.fullmatch(line)
        if mark:
            stamp = mark.group(1)
            if max(utc(started), now - timedelta(minutes=70)) <= utc(stamp) <= now:
                return sha + " " + stamp
            return


if __name__ == "__main__":
    try:
        result = observe()
    except Exception:
        result = None
    if not result:
        sys.exit(1)
    print(result)
