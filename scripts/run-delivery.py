#!/usr/bin/env python3
"""Release reviewed main through the existing SSH connection, without new services.

The caller may supply --candidate-image only after check-release-image.sh passed
for that exact local image in this trusted main CI job. All other images are
built and checked here before any application switch. No private server output
is forwarded, and a lost SSH reply is reported as unknown, never as published.
"""
import argparse
import contextlib
from dataclasses import dataclass
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tarfile
import tempfile

REPO = "samaasamaakrasivaa-cell/vibeon"
REMOTE = "https://github.com/" + REPO + ".git"
ROOT = Path(__file__).resolve().parents[1]
SHA = re.compile(r"[0-9a-f]{40}\Z")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}\Z")
HEX = re.compile(r"[0-9a-f]{64}\Z")
REMOTE_DIRECTORY = re.compile(r"/tmp/vibeon-delivery\.[A-Za-z0-9]{8}\Z")
IMAGE_LABELS = r'''{{$l := index .Config "Labels"}}{"id":{{json .Id}},"source":{{if $l}}{{json (index $l "org.opencontainers.image.revision")}}{{else}}null{{end}},"recipe":{{if $l}}{{json (index $l "io.vibeon.recipe-revision")}}{{else}}null{{end}}}'''
POLICY_KEYS = {"schema_version", "enabled", "shared_proxy_image", "compose_sha256", "legacy_tooling_sha256", "legacy_source", "legacy_image", "teacher_source", "placement_base", "placement_fallback"}
TOOLING_NAMES = {"vibeon.sh", "attach-proxy.sh"}
STORAGE_ONLY_PATHS = frozenset({
    b".github/workflows/linked-preflight.yml",
    b".github/workflows/linked-source.yml", b"scripts/linked-source.py", b"scripts/test-linked-source.py",
    b".github/workflows/ci.yml", b".github/workflows/delivery-preflight.yml",
    b"deploy/release-apply.py", b"deploy/release_capacity.py", b"deploy/release_retention.py",
    b"deploy/release_uploads_manifest.py",
    b"docs/CD-01-delivery.md", b"docs/RELEASE_RUNBOOK.md", b"scripts/run-delivery.py", b"scripts/test-delivery-plan.py",
    b"scripts/test-release-apply.py", b"scripts/test-release-apply-docker.py",
    b"scripts/test-release-capacity.py", b"scripts/test-release-retention.py",
    b"scripts/test-release-uploads-manifest.py",
})
STAGE_MARKER = ".vibeon-stage-v1"
CAPACITY_METRICS = {"archive_bytes", "backup_restore_bytes", "minimum_inode_margin", "minimum_space_margin_bytes"}
DAILY_BACKUP_SUCCESS = {"daily_backup_completed", "daily_backup_already_completed"}

CAPACITY_ERRORS = {"capacity_inventory_unavailable", "insufficient_pretransfer_space",
                   "release_already_running", "image_transfer_failed", "daily_backup_not_fresh", "daily_backup_interrupted", "daily_backup_verification_failed"}
CAPACITY_WARNING_MARGIN = 1024**3
RETENTION_METRICS = {"images_removed", "verified_full_backups", "full_backup_candidates", "full_backup_candidate_bytes"}
INVENTORY_METRICS = {"extra_backup_images", "unregistered_images", "other_retained_images", "image_sweep_deferred"}
OPTIONAL_RETENTION_METRICS = {"full_backups_removed", "full_backups_removed_bytes"}
ENGINE_CODES = {"materials_history_mismatch", "materials_transaction_failed", "materials_backup_required", "unexpected_current_image", "migration_set_mismatch", "schema_change_requires_separate_release", "configuration_changed_during_backup", "database_clients_still_connected", "insufficient_backup_space", "database_backup_failed", "uploads_backup_failed", "database_restore_verification_failed", "uploads_restore_verification_failed", "uploads_restore_content_mismatch", "restore_cleanup_failed", "app_switch_failed", "app_health_failed", "rollback_failed", "release_already_running", "interrupted_release_requires_recovery", "unknown_database_peer", "unsupported_volume_topology", "compose_contract_mismatch", "release_interrupted", "storage_only_identity_invalid", "daily_backup_identity_invalid", "daily_backup_not_fresh",
                "daily_backup_interrupted", "daily_backup_verification_failed"}
TOOLING_INSTALLER = r'''
import fcntl, hashlib, json, os, pathlib, re, sys, tempfile
NAMES = {"vibeon.sh", "attach-proxy.sh"}

def validate_tooling_hashes(current, approved, previous):
    # Complete validation precedes the first write, including for the other file.
    if any(not isinstance(values, dict) or set(values) != NAMES for values in (current, approved, previous)):
        raise ValueError("tooling_policy_invalid")
    if any(not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)
           for values in (current, approved, previous) for digest in values.values()):
        raise ValueError("tooling_policy_invalid")
    if any(current[name] not in {previous[name], approved[name]} for name in NAMES):
        raise ValueError("unknown_legacy_tooling")
    return sorted(name for name in NAMES if current[name] != approved[name])

def atomic(path, content):
    fd, temporary = tempfile.mkstemp(prefix=".delivery-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o700)
        os.replace(temporary, path)
        parent = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)

def install(root, stage, revision, previous, approved):
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ValueError("tooling_policy_invalid")
    fd = os.open(root / ".release.lock", os.O_CREAT | os.O_RDWR, 0o600)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("legacy_tooling_installation_locked") from None
        if any((root / name).is_symlink() or (stage / name).is_symlink() for name in NAMES):
            raise ValueError("unknown_legacy_tooling")
        old = {name: (root / name).read_bytes() for name in NAMES}
        new = {name: (stage / name).read_bytes() for name in NAMES}
        actual_new = {name: hashlib.sha256(value).hexdigest() for name, value in new.items()}
        if actual_new != approved:
            raise ValueError("staged_tooling_hash_mismatch")
        changes = validate_tooling_hashes({name: hashlib.sha256(value).hexdigest() for name, value in old.items()}, approved, previous)
        if not changes:
            return
        backup = root / "backups" / "tooling" / revision
        backup.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(backup.parent, 0o700)
        os.chmod(backup, 0o700)
        # Verify every existing backup before installing either file.
        for name in changes:
            destination = backup / name
            if destination.is_symlink() or (destination.exists() and destination.read_bytes() != old[name]):
                raise ValueError("tooling_backup_mismatch")
        for name in changes:
            if not (backup / name).exists():
                atomic(backup / name, old[name])
        for name in changes:
            atomic(root / name, new[name])
    finally:
        os.close(fd)

def main():
    os.umask(0o077)
    try:
        stage, revision, previous, approved = sys.argv[1:]
        if not re.fullmatch(r"/tmp/vibeon-delivery\.[A-Za-z0-9]{8}", stage):
            raise ValueError("tooling_policy_invalid")
        install(pathlib.Path("/opt/vibeon/deploy"), pathlib.Path(stage), revision, json.loads(previous), json.loads(approved))
        print('{"status":"installed"}')
        return 0
    except Exception as error:
        allowed = {"tooling_policy_invalid", "unknown_legacy_tooling", "staged_tooling_hash_mismatch", "legacy_tooling_installation_locked", "tooling_backup_mismatch"}
        reason = str(error) if isinstance(error, ValueError) and str(error) in allowed else "legacy_tooling_installation_failed"
        print(json.dumps({"status":"blocked", "reason":reason}, separators=(",", ":")))
        return 1

if __name__ == "__main__":
    sys.exit(main())
'''


class DeliveryError(Exception):
    """Only fixed codes chosen by this program are emitted."""


class CapacityBlocked(DeliveryError):
    def __init__(self, reason, metrics):
        super().__init__(reason)
        self.metrics = metrics


def capacity_reply(raw):
    report = object_reply(raw, "capacity_reply_invalid")
    metrics = {key: report[key] for key in CAPACITY_METRICS if type(report.get(key)) is int}
    if report.get("status") == "blocked":
        reason = report.get("reason")
        raise CapacityBlocked(reason if isinstance(reason, str) and reason in CAPACITY_ERRORS else "capacity_reply_invalid", metrics)
    if report.get("status") != "ready" or set(metrics) != CAPACITY_METRICS:
        raise DeliveryError("capacity_reply_invalid")
    return report


def retention_reply(report):
    summary = report.get("storage_retention")
    if (isinstance(summary, dict) and summary.get("status") in ("ok", "attention")
            and all(type(summary.get(key)) is int and summary[key] >= 0 for key in RETENTION_METRICS)):
        safe = {key: summary[key] for key in RETENTION_METRICS | {"status"}}
        if all(type(summary.get(key)) is int and summary[key] >= 0 for key in OPTIONAL_RETENTION_METRICS):
            safe.update({key: summary[key] for key in OPTIONAL_RETENTION_METRICS})
        safe.update({key: summary[key] for key in INVENTORY_METRICS
                     if type(summary.get(key)) is int and summary[key] >= 0})
        return safe
    return None


def archive_bytes(path):
    """Count the Docker save tar and expand already compressed saved layers."""
    total = path.stat().st_size
    try:
        with tarfile.open(path, mode="r:") as archive:
            manifest = json.load(archive.extractfile("manifest.json"))
            layers = {layer for image in manifest for layer in image["Layers"]}
            for layer in layers:
                member = archive.getmember(layer)
                if not member.isfile():
                    raise ValueError()
                with archive.extractfile(member) as stream:
                    magic = stream.read(4)
                    if magic.startswith(b"\x1f\x8b"):
                        stream.seek(0)
                        with gzip.GzipFile(fileobj=stream) as expanded:
                            size = sum(len(chunk) for chunk in iter(lambda: expanded.read(1024**2), b""))
                        total += max(0, size - member.size)
                    elif magic == b"\x28\xb5\x2f\xfd":
                        raise ValueError()  # Refuse an unsupported sizing format.
        return total
    except (OSError, EOFError, KeyError, TypeError, ValueError, tarfile.TarError):
        raise DeliveryError("release_archive_size_unavailable") from None


def child_environment():
    return {k: v for k, v in os.environ.items() if k not in {"SSH_KEY", "SSH_HOST"}}


def command(args, reason, *, data=None, output=None, timeout=300, cwd=ROOT):
    try:
        result = subprocess.run(args, input=data, stdout=output if output is not None else subprocess.PIPE,
                                stderr=subprocess.PIPE, cwd=cwd, env=child_environment(), timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise DeliveryError(reason) from None
    if result.returncode:
        raise DeliveryError(reason)
    return result.stdout or b""


def object_reply(raw, reason):
    try:
        if len(raw) > 1024 * 1024:
            raise ValueError()
        value = json.loads(raw)
        if not isinstance(value, dict):
            raise ValueError()
        return value
    except (TypeError, ValueError):
        raise DeliveryError(reason) from None


def verify_compose_reference(policy, source):
    if not source or hashlib.sha256(source).hexdigest() != policy["compose_sha256"]:
        raise DeliveryError("compose_reference_mismatch")


# Give the runner only a fixed verdict. The executor checks again under lock.
COMPOSE_CHECK = r"""
import hashlib, os, stat, sys
fd = os.open("/opt/vibeon/deploy/docker-compose.prod.yml",
             os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOATIME)
with os.fdopen(fd, 'rb') as stream:
    before = os.fstat(fd)
    if not stat.S_ISREG(before.st_mode) or not 0 < before.st_size <= 65536:
        sys.exit(1)
    data = stream.read(65537)
    if len(data) != before.st_size or before.st_ctime_ns != os.fstat(fd).st_ctime_ns:
        sys.exit(1)
print("exact" if hashlib.sha256(data).hexdigest() == sys.argv[1] else "different")
"""


def check_server_compose(connection, policy):
    digest = policy["compose_sha256"]
    if not HEX.fullmatch(digest):
        raise DeliveryError("release_policy_invalid")
    verdict = connection.run("python3 -I -B - " + digest, "compose_check_unavailable",
                             data=COMPOSE_CHECK.encode(), timeout=30)
    if verdict == b"different\n":
        raise DeliveryError("compose_contract_mismatch")
    if verdict != b"exact\n":
        raise DeliveryError("compose_check_unavailable")


def validate_policy(policy):
    if not isinstance(policy, dict) or set(policy) != POLICY_KEYS or policy.get("schema_version") != 1 or type(policy.get("enabled")) is not bool:
        raise DeliveryError("release_policy_invalid")
    for name in ("legacy_source", "teacher_source", "placement_base", "placement_fallback"):
        if not isinstance(policy[name], str) or not SHA.fullmatch(policy[name]):
            raise DeliveryError("release_policy_invalid")
    if not isinstance(policy["compose_sha256"], str) or not HEX.fullmatch(policy["compose_sha256"]) or not isinstance(policy["legacy_image"], str) or not DIGEST.fullmatch(policy["legacy_image"]):
        raise DeliveryError("release_policy_invalid")
    proxy = policy["shared_proxy_image"]
    if proxy is not None and (not isinstance(proxy, str) or not DIGEST.fullmatch(proxy)):
        raise DeliveryError("release_policy_invalid")
    if policy["enabled"] and proxy is None:
        raise DeliveryError("reviewed_proxy_identity_required")
    tooling = policy["legacy_tooling_sha256"]
    if not isinstance(tooling, dict) or set(tooling) != TOOLING_NAMES or any(not isinstance(v, str) or not HEX.fullmatch(v) for v in tooling.values()):
        raise DeliveryError("release_policy_invalid")
    return policy


@dataclass(frozen=True)
class State:
    image: str
    revision: str
    health_version: str


@dataclass(frozen=True)
class Phase:
    source: str
    fallback_source: str
    # None means build/check a fallback before the first switch; a digest means
    # the already running compatible image remains on the server for rollback.
    fallback_image: str | None = None


def preflight_state(report):
    if report.get("schema_version") != 1 or report.get("read_only") is not True or report.get("status") != "observed":
        raise DeliveryError("server_preflight_blocked")
    checks = report.get("checks", {})
    image, revision, health = checks.get("app_image_id"), checks.get("app_revision"), checks.get("health_version")
    if checks.get("health_ok") is not True or not isinstance(image, str) or not DIGEST.fullmatch(image):
        raise DeliveryError("current_server_identity_unavailable")
    if not isinstance(revision, str) or not isinstance(health, str):
        raise DeliveryError("current_server_identity_unavailable")
    return State(image, revision, health)


def make_plan(policy, target, state, is_ancestor):
    """Pure, narrow bootstrap/ordinary-release state machine."""
    validate_policy(policy)
    if not SHA.fullmatch(target) or not DIGEST.fullmatch(state.image):
        raise DeliveryError("invalid_release_identity")
    if not is_ancestor(policy["placement_base"], target):
        raise DeliveryError("target_missing_approved_placement_base")
    if state.image == policy["legacy_image"]:
        if state.revision != "unlabelled" or state.health_version != "dev":
            raise DeliveryError("ambiguous_legacy_state")
        return [Phase(policy["teacher_source"], policy["legacy_source"]), Phase(target, policy["placement_fallback"])]
    if not SHA.fullmatch(state.revision) or state.health_version != state.revision:
        raise DeliveryError("unknown_or_ambiguous_server_state")
    if state.revision == policy["teacher_source"]:
        if not is_ancestor(state.revision, target):
            raise DeliveryError("target_would_downgrade")
        return [Phase(target, policy["placement_fallback"])]
    if state.revision == policy["placement_fallback"] or is_ancestor(policy["placement_base"], state.revision):
        if not is_ancestor(state.revision, target):
            raise DeliveryError("target_would_downgrade")
        if state.revision == target:
            return []
        return [Phase(target, state.revision, state.image)]
    raise DeliveryError("unknown_server_source")


def storage_only_changes(target, state, phases):
    # Reuse the release planner's ancestor/bootstrap checks. Only an ordinary
    # release with the current, healthy application as fallback can skip an image.
    if phases != [Phase(target, state.revision, state.image)]:
        return False
    if not SHA.fullmatch(state.revision) or state.health_version != state.revision:
        return False
    raw = command(["git", "diff", "--no-ext-diff", "--no-renames", "--name-only", "-z",
                   state.revision, target, "--"], "release_diff_unavailable")
    if not raw or not raw.endswith(b"\0"):
        return False
    changed = set(raw[:-1].split(b"\0"))
    return changed <= STORAGE_ONLY_PATHS


def ensure_commit(sha):
    try:
        command(["git", "cat-file", "-e", sha + "^{commit}"], "git_source_unavailable")
    except DeliveryError:
        command(["git", "fetch", "--no-tags", REMOTE, sha], "git_source_unavailable")


def is_ancestor(base, head):
    ensure_commit(base)
    ensure_commit(head)
    try:
        result = subprocess.run(["git", "merge-base", "--is-ancestor", base, head], cwd=ROOT,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=child_environment(), timeout=30, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise DeliveryError("git_ancestry_unavailable") from None
    if result.returncode not in (0, 1):
        raise DeliveryError("git_ancestry_unavailable")
    return result.returncode == 0


def assert_current_main(expected, remote_reply=None):
    raw = command(["git", "ls-remote", REMOTE, "refs/heads/main"], "main_head_unavailable") if remote_reply is None else remote_reply
    try:
        entries = raw.decode("ascii").strip().splitlines()
        fields = entries[0].split() if len(entries) == 1 else []
    except (UnicodeError, IndexError):
        fields = []
    if fields != [expected, "refs/heads/main"]:
        raise DeliveryError("main_changed_before_release")


def committed_file(sha, path):
    return command(["git", "show", sha + ":" + path], "reviewed_release_file_unavailable")


def verify_local_image(image, source, recipe):
    if not DIGEST.fullmatch(image):
        raise DeliveryError("candidate_image_invalid")
    metadata = object_reply(command(["docker", "image", "inspect", "--format", IMAGE_LABELS, image], "candidate_image_unavailable"), "candidate_image_metadata_invalid")
    if metadata != {"id": image, "source": source, "recipe": recipe}:
        raise DeliveryError("candidate_image_provenance_mismatch")


def build_image(source, recipe, directory, recipe_bytes, checker):
    ensure_commit(source)
    context = directory / source
    context.mkdir()
    archive = directory / (source + ".tar")
    with archive.open("wb") as output:
        command(["git", "archive", "--format=tar", source], "source_archive_failed", output=output)
    try:
        with tarfile.open(archive) as contents:
            contents.extractall(context, filter="data")
    except (OSError, tarfile.TarError, TypeError):
        raise DeliveryError("source_archive_invalid") from None
    archive.unlink()
    (context / "Dockerfile").write_bytes(recipe_bytes)
    tag = "vibeon-delivery:" + source[:12] + "-" + recipe[:12]
    command(["docker", "build", "--build-arg", "BUILD_STAMP=" + source, "--build-arg", "APP_VERSION=" + source,
             "--label", "org.opencontainers.image.revision=" + source,
             "--label", "io.vibeon.recipe-revision=" + recipe, "-t", tag, str(context)], "release_image_build_failed", timeout=1800)
    image = command(["docker", "image", "inspect", "--format", "{{.Id}}", tag], "built_image_unavailable").decode().strip()
    verify_local_image(image, source, recipe)
    command(["bash", str(checker), image, source], "release_image_smoke_failed", timeout=600)
    return image


class Connection:
    def __init__(self, directory):
        key, host = os.environ.get("SSH_KEY", ""), os.environ.get("SSH_HOST", "")
        if not key or not host:
            raise DeliveryError("ssh_connection_unavailable")
        if not re.fullmatch(r"[A-Za-z0-9.:-]+", host) or host.startswith("-"):
            raise DeliveryError("ssh_host_invalid")
        self.directory, self.remote_directory = directory, None
        directory.mkdir(mode=0o700)
        private_key = directory / "id"
        # Match the proven shell `printf '%s\n'`: Secrets may omit the final
        # newline required by OpenSSH's private-key parser.
        private_key.write_text(key + "\n")
        private_key.chmod(0o600)
        hosts = command(["ssh-keyscan", "-T", "15", host], "ssh_host_key_unavailable", timeout=30)
        if not hosts.strip():
            raise DeliveryError("ssh_host_key_unavailable")
        (directory / "known_hosts").write_bytes(hosts)
        config = ("Host srv\n  HostName " + host + "\n  User root\n  IdentityFile " + str(private_key)
                  + "\n  UserKnownHostsFile " + str(directory / "known_hosts")
                  + "\n  StrictHostKeyChecking yes\n  IdentitiesOnly yes\n  BatchMode yes\n  ConnectTimeout 15\n  ServerAliveInterval 15\n  ServerAliveCountMax 3\n")
        self.config = directory / "config"
        self.config.write_text(config)
        self.config.chmod(0o600)

    def ssh_args(self, remote):
        return ["ssh", "-F", str(self.config), "srv", remote]

    def run(self, remote, reason, *, data=None, timeout=300):
        return command(self.ssh_args(remote), reason, data=data, timeout=timeout)

    def stage(self, recipe):
        path = self.run("umask 077; mktemp -d /tmp/vibeon-delivery.XXXXXXXX", "remote_staging_failed").decode().strip()
        if not REMOTE_DIRECTORY.fullmatch(path):
            raise DeliveryError("remote_staging_identity_invalid")
        self.remote_directory = path
        self.run("umask 077; cat > " + shlex.quote(path + "/" + STAGE_MARKER),
                 "remote_staging_failed", data=b"vibeon-delivery-v1\n")
        names = ("release-preflight.sh", "release-apply.py", "release_capacity.py",
                 "release_retention.py", "release_uploads_manifest.py", "vibeon.sh", "attach-proxy.sh")
        for name in names:
            destination = shlex.quote(path + "/" + name)
            self.run("umask 077; cat > " + destination + " && chmod 700 " + destination,
                     "remote_script_upload_failed", data=committed_file(recipe, "deploy/" + name))

    def preflight(self, proxy, recipe, *, with_peer=False):
        source = committed_file(recipe, "deploy/release-preflight.sh")
        remote = "env VIBEON_EXPECTED_PROXY_IMAGE=" + shlex.quote(proxy) + " bash -s"
        raw = self.run(remote, "server_preflight_blocked", data=source)
        report = object_reply(raw, "preflight_reply_invalid")
        state = preflight_state(report)
        if with_peer:
            count = report["checks"].get("trusted_proxy_count")
            return state, type(count) is int and count == 1
        return state

    def capacity(self, recipe, archive, phases, images=(), *, fresh_daily=False):
        args = ["python3", "-", "probe", str(archive), str(phases), *images]
        if fresh_daily:
            args.append("--fresh-daily")
        remote = shlex.join(args)
        source = committed_file(recipe, "deploy/release_capacity.py")
        raw = self.run(remote, "capacity_probe_failed", data=source)
        return capacity_reply(raw)

    def install_tooling(self, recipe, policy):
        approved = {name: hashlib.sha256(committed_file(recipe, "deploy/" + name)).hexdigest() for name in TOOLING_NAMES}
        args = ["python3", "-", self.remote_directory, recipe,
                json.dumps(policy["legacy_tooling_sha256"], sort_keys=True), json.dumps(approved, sort_keys=True)]
        report = object_reply(self.run(shlex.join(args), "legacy_tooling_installation_failed", data=TOOLING_INSTALLER.encode()), "legacy_tooling_reply_invalid")
        if report != {"status": "installed"}:
            raise DeliveryError("legacy_tooling_installation_failed")

    def transfer(self, archive, size, phases, images, *, fresh_daily=False):
        # The first probe has already passed. Recheck under the server release
        # lock and hold the same lock until docker load exits.
        args = ["python3", self.remote_directory + "/release_capacity.py", "load", str(size), str(phases), *images]
        if fresh_daily:
            args.append("--fresh-daily")
        remote = shlex.join(args)
        processes = []
        with archive.open("rb") as stream, tempfile.TemporaryFile() as errors:
            try:
                compressed = subprocess.Popen(["gzip", "-1"], stdin=stream, stdout=subprocess.PIPE,
                                              stderr=errors, env=child_environment())
                processes.append(compressed)
                upload = subprocess.Popen(self.ssh_args(remote), stdin=compressed.stdout, stdout=subprocess.PIPE,
                                          stderr=errors, env=child_environment())
                processes.append(upload)
                compressed.stdout.close()
                reply, _ = upload.communicate(timeout=1200)
                if upload.returncode:
                    raise DeliveryError("image_transfer_failed")
                capacity_reply(reply)
                if compressed.wait(timeout=30):
                    raise DeliveryError("image_transfer_failed")
            except (OSError, subprocess.TimeoutExpired):
                raise DeliveryError("image_transfer_failed") from None
            finally:
                for process in reversed(processes):
                    if process.poll() is None:
                        process.kill()
                        with contextlib.suppress(subprocess.TimeoutExpired):
                            process.wait(timeout=10)

    def verify_loaded(self, images):
        for image in images:
            reply = self.run("docker image inspect --format '{{.Id}}' " + shlex.quote(image), "loaded_image_unavailable")
            if reply.decode().strip() != image:
                raise DeliveryError("loaded_image_identity_mismatch")

    def apply(self, phase, image, fallback, expected, policy, *, storage_only=False, daily_full_backup=False, materials=False):
        args = ["python3", "-B", self.remote_directory + "/release-apply.py", "--sha", phase.source, "--image", image,
                "--rollback-sha", phase.fallback_source, "--rollback-image", fallback,
                "--compose-sha256", policy["compose_sha256"], "--expected-current-image", expected,
                "--allowed-proxy-image", policy["shared_proxy_image"]]
        if materials:
            args.append("--materials-665")
        elif storage_only:
            args.append("--storage-only")
        elif daily_full_backup:
            args.append("--daily-full-backup")
        # An executor may correctly return nonzero after rollback. Capture its
        # JSON separately from transport errors without ever forwarding stderr.
        try:
            reply = subprocess.run(self.ssh_args(shlex.join(args)), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   env=child_environment(), timeout=1800, check=False)
        except (OSError, subprocess.TimeoutExpired):
            raise DeliveryError("release_result_unknown") from None
        if reply.returncode == 255:
            raise DeliveryError("release_result_unknown")
        report = object_reply(reply.stdout, "release_result_unknown")
        status = report.get("status")
        expected_statuses = DAILY_BACKUP_SUCCESS if daily_full_backup else (
            ("storage_maintained",) if storage_only else ("released",))
        if status in expected_statuses and reply.returncode == 0 and report.get("sha") == phase.source and report.get("image") == image:
            result = {"status": status, "sha": phase.source, "image": image}
            if summary := retention_reply(report):
                result["storage_retention"] = summary
            return result
        if not storage_only and not daily_full_backup and status == "rolled_back" and reply.returncode != 0 and report.get("sha") == phase.fallback_source and report.get("image") == fallback:
            return {"status": "rolled_back", "sha": phase.fallback_source, "image": fallback,
                    "reason": report.get("reason") if report.get("reason") in ENGINE_CODES else "executor_failed"}
        if (status in {"blocked", "unchanged"} or daily_full_backup and status == "daily_backup_failed") and reply.returncode != 0:
            return {"status": status, "reason": report.get("reason") if report.get("reason") in ENGINE_CODES else "executor_failed"}
        raise DeliveryError("release_result_unknown")

    def stage_operation(self, recipe, mode):
        if not self.remote_directory or not REMOTE_DIRECTORY.fullmatch(self.remote_directory):
            return None
        args = ["python3", "-", mode, "0", "1", "--stage", self.remote_directory]
        source = committed_file(recipe, "deploy/release_capacity.py")
        result = object_reply(self.run(shlex.join(args), "remote_staging_cleanup_failed", data=source),
                              "remote_staging_cleanup_failed")
        count = result.get("stages_removed")
        if result.get("status") != "ready" or type(count) is not int or count < 0:
            raise DeliveryError("remote_staging_cleanup_failed")
        return count

    def cleanup(self, recipe):
        with contextlib.suppress(DeliveryError):
            self.stage_operation(recipe, "cleanup")


def sweep_staging(connection, recipe, report):
    try:
        report["obsolete_stages_removed"] = connection.stage_operation(recipe, "sweep")
    except DeliveryError:
        report["staging_cleanup"] = "attention"


def deliver(target, policy, candidate_image=None):
    assert_current_main(target)
    ensure_commit(target)
    recipe_bytes = committed_file(target, "Dockerfile")
    completed = []
    import_candidates = []
    before_transfer = None
    last_probe = None
    reclaimed = None
    with tempfile.TemporaryDirectory(prefix="vibeon-delivery-") as temporary:
        workspace = Path(temporary)
        checker = workspace / "check-release-image.sh"
        checker.write_bytes(committed_file(target, "scripts/check-release-image.sh"))
        connection = Connection(workspace / "ssh")
        try:
            check_server_compose(connection, policy)
            state = connection.preflight(policy["shared_proxy_image"], target)
            phases = make_plan(policy, target, state, is_ancestor)
            if not phases:
                return {"status": "already_current", "sha": target, "image": state.image}
            # #550: require a verified snapshot for the first switch (and any retry
            # after rollback) from the last published revision before Compose drift.
            if state.revision == "24050643ef8f87d40e32e76372f2859e6fc19328":
                connection.capacity(target, 0, len(phases), fresh_daily=True)
            if storage_only_changes(target, state, phases):
                before_transfer = last_probe = connection.capacity(target, 0, 1)
                assert_current_main(target)
                connection.stage(target)
                last_probe = connection.capacity(target, 0, 1)
                if connection.preflight(policy["shared_proxy_image"], target) != state:
                    raise DeliveryError("current_image_changed_before_release")
                assert_current_main(target)
                phase = Phase(state.revision, state.revision, state.image)
                report = connection.apply(phase, state.image, state.image, state.image, policy, storage_only=True)
                report["storage_capacity"] = capacity_metrics(before_transfer)
                report["storage_capacity_latest"] = capacity_metrics(last_probe)
                if report["status"] == "storage_maintained":
                    report["maintenance_revision"] = target
                    sweep_staging(connection, target, report)
                return report
            # Probe capacity before staging. #665 never rotates recovery sets.
            before_transfer = last_probe = connection.capacity(target, 0, len(phases))
            assert_current_main(target)
            connection.stage(target)
            if connection.preflight(policy["shared_proxy_image"], target) != state:
                raise DeliveryError("current_image_changed_before_release")
            assert_current_main(target)
            # #665 must keep all previous recovery sets and images. No rotation.
            materials = state.revision == "69480c04e79ae162ec3d453337ab724212399cf1"
            if materials:
                approved = "895c8c58c8fcba45f3ab4545f3ef72633f255de6"
                if phases != [Phase(target, state.revision, state.image)] or not is_ancestor(approved, target):
                    raise DeliveryError("materials_scope_changed")
                changes = command(["git", "diff", "--no-renames", "--name-only", "-z", approved, target, "--"],
                                  "release_diff_unavailable")
                reviewed = {b"deploy/release-apply.py", b"scripts/run-delivery.py", b"scripts/test-release-apply.py",
                            b"scripts/test-release-apply-docker.py", b"scripts/test-release-capacity.py",
                            b"docs/RELEASE_RUNBOOK.md"}
                if not changes.endswith(b"\0") or set(changes[:-1].split(b"\0")) != reviewed:
                    raise DeliveryError("materials_scope_changed")
            else:
                live = Phase(state.revision, state.revision, state.image)
                reclaim = connection.apply(live, state.image, state.image, state.image, policy, storage_only=True)
                if reclaim["status"] != "storage_maintained":
                    report = {"status": reclaim.get("status", "blocked"),
                              "reason": reclaim.get("reason", "storage_reclaim_failed"),
                              "storage_capacity": capacity_metrics(before_transfer),
                              "storage_capacity_latest": capacity_metrics(last_probe)}
                    if summary := reclaim.get("storage_retention"):
                        report["storage_retention"] = summary
                    return report
                reclaimed = reclaim.get("storage_retention")
            built = {}
            if candidate_image:
                verify_local_image(candidate_image, target, target)
                built[target] = candidate_image
            needed = {p.source for p in phases} | {p.fallback_source for p in phases if p.fallback_image is None}
            for source in sorted(needed):
                if source not in built:
                    built[source] = build_image(source, target, workspace, recipe_bytes, checker)
            # Every bootstrap image and fallback is now tested, before any switch.
            images = sorted({built[source] for source in needed})
            assert_current_main(target)
            probe = connection.capacity(target, 0, len(phases), images)
            last_probe = probe
            present = probe.get("present_images")
            if not isinstance(present, list) or any(not isinstance(image, str) or image not in images for image in present):
                raise DeliveryError("capacity_reply_invalid")
            missing = sorted(set(images).difference(present))
            if missing:
                archive = workspace / "release.tar"
                command(["docker", "save", "-o", str(archive), *missing], "release_archive_failed", timeout=300)
                size = archive_bytes(archive)
                probe = connection.capacity(target, size, len(phases))
            before_transfer = last_probe = probe
            if probe["minimum_space_margin_bytes"] < CAPACITY_WARNING_MARGIN:
                print("::warning::VibeOn has less than 1 GiB beyond the calculated release budget. "
                      "Review the storage measurements in issue #67.", flush=True)
            assert_current_main(target)
            connection.stage(target)
            if missing:
                import_candidates = missing
                connection.transfer(archive, size, len(phases), missing)
            connection.verify_loaded(images)
            last_probe = connection.capacity(target, 0, len(phases))
            assert_current_main(target)
            connection.install_tooling(target, policy)
            expected = state.image
            retention = None
            for index, phase in enumerate(phases):
                last_probe = connection.capacity(target, 0, len(phases) - index)
                latest = connection.preflight(policy["shared_proxy_image"], target)
                if latest.image != expected:
                    raise DeliveryError("current_image_changed_before_release")
                assert_current_main(target)  # Last external check before executor.
                mode = {"materials": True} if materials else {}
                result = connection.apply(phase, built[phase.source], phase.fallback_image or built[phase.fallback_source],
                                          expected, policy, **mode)
                if result["status"] != "released":
                    result["completed_phases"] = completed
                    result["storage_capacity"] = capacity_metrics(before_transfer)
                    result["storage_capacity_latest"] = capacity_metrics(last_probe)
                    if import_candidates:
                        result["storage_import_candidates"] = import_candidates
                    return result
                completed.append(result["sha"])
                expected = result["image"]
                retention = result.get("storage_retention")
            report = {"status": "released", "sha": target, "image": expected, "completed_phases": completed,
                      "storage_capacity": capacity_metrics(before_transfer),
                      "storage_capacity_latest": capacity_metrics(last_probe)}
            if retention is not None:
                if reclaimed:
                    retention = dict(retention)
                    for key in ("full_backups_removed", "full_backups_removed_bytes", "images_removed"):
                        if type(reclaimed.get(key)) is int and type(retention.get(key)) is int:
                            retention[key] += reclaimed[key]
                report["storage_retention"] = retention
            elif reclaimed:
                report["storage_retention"] = reclaimed
            sweep_staging(connection, target, report)
            return report
        except DeliveryError as error:
            report = {"status": "unknown" if str(error) == "release_result_unknown" else "blocked", "reason": str(error)}
            if before_transfer is not None:
                report["storage_capacity"] = capacity_metrics(before_transfer)
            if isinstance(error, CapacityBlocked) and error.metrics:
                report["storage_capacity_latest" if before_transfer is not None else "storage_capacity"] = error.metrics
            elif last_probe is not None:
                report["storage_capacity_latest" if before_transfer is not None else "storage_capacity"] = capacity_metrics(last_probe)
            if completed:
                report["completed_phases"] = completed
            if import_candidates:
                report["storage_import_candidates"] = import_candidates
            if reclaimed:
                report["storage_retention"] = reclaimed
            return report
        finally:
            connection.cleanup(target)


def daily_full_backup(target, policy):
    assert_current_main(target)
    with tempfile.TemporaryDirectory(prefix="vibeon-daily-backup-") as temporary:
        connection = Connection(Path(temporary) / "ssh")
        try:
            check_server_compose(connection, policy)
            state = connection.preflight(policy["shared_proxy_image"], target)
            # A daily backup snapshots a fully initialized, already published app.
            if (state.image == policy["legacy_image"] or not SHA.fullmatch(state.revision)
                    or state.health_version != state.revision or not is_ancestor(state.revision, target)
                    or (state.revision != policy["placement_fallback"]
                        and not is_ancestor(policy["placement_base"], state.revision))):
                raise DeliveryError("daily_backup_identity_invalid")
            before = connection.capacity(target, 0, 1)
            assert_current_main(target)
            connection.stage(target)
            if connection.preflight(policy["shared_proxy_image"], target) != state:
                raise DeliveryError("current_image_changed_before_release")
            latest = connection.capacity(target, 0, 1)
            assert_current_main(target)
            phase = Phase(state.revision, state.revision, state.image)
            report = connection.apply(phase, state.image, state.image, state.image, policy, daily_full_backup=True)
            report["storage_capacity"] = capacity_metrics(before)
            report["storage_capacity_latest"] = capacity_metrics(latest)
            if report["status"] in DAILY_BACKUP_SUCCESS:
                report["maintenance_revision"] = target
                sweep_staging(connection, target, report)
            return report
        finally:
            connection.cleanup(target)


def capacity_metrics(probe):
    return {key: probe[key] for key in CAPACITY_METRICS if type(probe.get(key)) is int}


def measure_image(image, target):
    verify_local_image(image, target, target)
    with tempfile.TemporaryDirectory(prefix="vibeon-capacity-") as temporary:
        archive = Path(temporary) / "release.tar"
        command(["docker", "save", "-o", str(archive), image], "release_archive_failed", timeout=300)
        size = archive_bytes(archive)
    return {"status": "measured", "sha": target, "image": image, "archive_bytes": size,
            "image_ingest_reserve_bytes": 3 * size}


def job_summary(report, measurement=False):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    heading = "VibeOn candidate archive measurement" if measurement else "VibeOn release storage checks"
    lines = [f"## {heading}", "", f"Result: `{report['status']}`."]
    if report.get("reason"):
        lines.append(f"Reason: `{report['reason']}`.")
    if report["status"] in ("storage_maintained", "daily_backup_completed", "daily_backup_already_completed"):
        lines.extend(["", f"Storage rules revision: `{report['maintenance_revision']}`.",
                      f"The site still runs application revision `{report['sha']}`; no application image was uploaded or published."])
    if measurement and report["status"] == "measured":
        lines.extend(["", f"Verified CI revision: `{report['sha']}`.",
                      f"Verified local Docker image: `{report['image']}`.",
                      f"Expanded archive: {report['archive_bytes']:,} bytes.",
                      f"Ingest reserve if absent on server: {report['image_ingest_reserve_bytes']:,} bytes.",
                      "This isolated runner measurement does not inspect the production server."])
    metrics = (
        ("Archive used by the storage guard (bytes)", "archive_bytes"),
        ("Backup and restore budget (bytes)", "backup_restore_bytes"),
        ("Lowest filesystem headroom (bytes)", "minimum_space_margin_bytes"),
        ("Lowest inode headroom", "minimum_inode_margin"),
    )
    for key, title in (("storage_capacity", "Before staging"), ("storage_capacity_latest", "Most recent check")):
        if (snapshot := report.get(key)):
            lines.extend(["", f"### {title}", "", "| Measurement | Value |", "| --- | ---: |"])
            lines.extend(f"| {label} | {snapshot[name]:,} |" for label, name in metrics if name in snapshot)
    if (retention := retention_reply(report)):
        lines.extend(["", f"Retention result: `{retention['status']}`."])
        for key, label in (("images_removed", "Old images removed"),
                           ("extra_backup_images", "Additional images required by recovery"),
                           ("unregistered_images", "Unregistered image candidates (manual review only)"),
                           ("other_retained_images", "Other tracked images outside the release pair"),
                           ("image_sweep_deferred", "Cleanup deferred without distinct fallback"),
                           ("verified_full_backups", "Verified full backups"),
                           ("full_backups_removed", "Old full backups removed"),
                           ("full_backups_removed_bytes", "Logical size of removed full backups (bytes)")):
            if key in retention:
                lines.append(f"- {label}: {retention[key]:,}")
    if any(report.get(key, {}).get("minimum_space_margin_bytes", CAPACITY_WARNING_MARGIN) < CAPACITY_WARNING_MARGIN
           for key in ("storage_capacity", "storage_capacity_latest")):
        lines.extend(["", "Storage is below the 1 GiB warning margin. Review issue #67 before another release."])
    try:
        with Path(path).open("a", encoding="utf-8") as summary:
            summary.write("\n".join(lines) + "\n")
    except OSError:
        print("::warning::Could not append the VibeOn release storage job summary.", flush=True)


def emit_release_receipt(report, candidate):
    """Pass only verified public identifiers to the next step of this job."""
    output = os.environ.get("GITHUB_OUTPUT")
    if report.get("status") != "released" or not output:
        return
    sha, image = report.get("sha"), report.get("image")
    run = os.environ.get("GITHUB_RUN_ID", "") + "." + os.environ.get("GITHUB_RUN_ATTEMPT", "")
    phases = report.get("completed_phases")
    valid = (isinstance(sha, str) and SHA.fullmatch(sha) and sha == os.environ.get("GITHUB_SHA")
             and isinstance(image, str) and DIGEST.fullmatch(image) and image == candidate
             and isinstance(phases, list) and phases and phases[-1] == sha
             and re.fullmatch(r"[1-9][0-9]*\.[1-9][0-9]*", run))
    if not valid:
        print("::error::Release completed. Image acceptance blocked by inconsistent provenance.", flush=True)
        return
    receipt = {"status": "released", "sha": sha, "image": image, "run": run}
    try:
        with Path(output).open("a", encoding="utf-8") as stream:
            stream.write("receipt=" + json.dumps(receipt, separators=(",", ":")) + "\n")
    except OSError:
        print("::error::Release completed. Image acceptance unavailable (step output failed).", flush=True)


class SafeParser(argparse.ArgumentParser):
    def error(self, _message):
        raise DeliveryError("invalid_arguments")


def main():
    measurement = False
    try:
        parser = SafeParser(add_help=False)
        mode = parser.add_mutually_exclusive_group()
        mode.add_argument("--candidate-image")
        mode.add_argument("--measure-image")
        mode.add_argument("--daily-full-backup", action="store_true")
        args = parser.parse_args()
        target = os.environ.get("GITHUB_SHA", "")
        measurement = args.measure_image is not None
        if (os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("GITHUB_REPOSITORY") != REPO
                or not SHA.fullmatch(target)):
            raise DeliveryError("trusted_ci_required")
        if measurement:
            if os.environ.get("GITHUB_EVENT_NAME") != "pull_request":
                raise DeliveryError("pull_request_measurement_required")
            report = measure_image(args.measure_image, target)
        else:
            event = os.environ.get("GITHUB_EVENT_NAME")
            if os.environ.get("GITHUB_REF") != "refs/heads/main" or (
                    args.daily_full_backup and (event not in ("schedule", "workflow_dispatch") or os.environ.get("GITHUB_WORKFLOW") != "Delivery preflight")
                    or not args.daily_full_backup and event != "push"):
                raise DeliveryError("trusted_main_ci_required")
            policy = validate_policy(object_reply(committed_file(target, "deploy/release-policy.json"), "release_policy_invalid"))
            verify_compose_reference(policy, committed_file(target, "deploy/docker-compose.prod.yml"))
            if not policy["enabled"]:
                report = {"status": "disabled", "reason": "release_policy_disabled"}
            elif args.daily_full_backup:
                report = daily_full_backup(target, policy)
            else:
                report = deliver(target, policy, args.candidate_image)
    except DeliveryError as error:
        report = {"status": "blocked", "reason": str(error)}
    except BaseException:
        report = {"status": "unknown", "reason": "delivery_interrupted_or_failed"}
    if report.get("reason") == "daily_backup_not_fresh":
        print("::warning::VibeOn CD blocked until the daily full backup is verified. "
              "Review the backup and storage checks in this job.", flush=True)
    if report.get("reason") == "insufficient_pretransfer_space":
        print("::warning::VibeOn CD stopped at a storage check. Confirm free space and inode counts "
              "in issue #67 before retrying. The storage_capacity fields show the limiting margins.",
              flush=True)
    if retention := retention_reply(report):
        if retention["status"] == "attention" or any(retention.get(key) for key in INVENTORY_METRICS):
            print("::warning::Review VibeOn storage summary before manual cleanup. Preserve recovery images.", flush=True)
    if measurement and report.get("archive_bytes", 0) > 1_300_000_000:
        print("::warning::VibeOn expanded archive exceeds the 1.30 GB release budget. Review layer growth.", flush=True)
    job_summary(report, measurement)
    if report.get("status") == "released":
        emit_release_receipt(report, args.candidate_image)
    print(json.dumps(report, sort_keys=True, separators=(",", ":")))
    return 0 if report["status"] in {"released", "already_current", "disabled", "measured", "storage_maintained",
                                     "daily_backup_completed", "daily_backup_already_completed"} else 1


if __name__ == "__main__":
    sys.exit(main())
