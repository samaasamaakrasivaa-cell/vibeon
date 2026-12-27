"""VibeOn-only read-only disk inventory. Never removes or changes anything."""
import base64
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path("/opt/vibeon/deploy")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
SHA = re.compile(r"[0-9a-f]{40}")
SAFE_TAGS = {"vibeon-retained", "vibeon-release", "vibeon-app", "vibeon"}
ARCHIVE_BYTES = 1_053_217_810
PHASE = "bootstrap"
def phase(value):
    global PHASE
    PHASE = value

REQUIRED_TABLES = {"LessonInstance", "Answer", "Homework", "LessonTemplate", "Task"}

def docker(*args, timeout=45, stdin=None):
    return subprocess.run(
        ["docker", *args], stdin=stdin, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, text=False, check=True, timeout=timeout,
    ).stdout.decode("utf-8", errors="strict").strip()

def eligible_reason(digest, revision, tags, digests, labels, containers, protected, history):
    if digest in protected:
        return "protected"
    if digest not in history:
        return "unregistered"
    if revision != history[digest] or not SHA.fullmatch(revision):
        return "revision_mismatch"
    if not isinstance(labels, dict) or not SHA.fullmatch(str(labels.get("io.vibeon.recipe-revision", ""))):
        return "recipe_mismatch"
    if containers:
        return "container_reference"
    tag = "vibeon-retained:sha256-" + digest.removeprefix("sha256:")
    if tags != [tag]:
        return "extra_or_missing_tag"
    if digests not in (None, [], ["vibeon-retained@" + digest]):
        return "external_digest"
    return "eligible_exact_retained_tag"

def known_alias_pair(digest, revision, tags, digests, labels):
    """Recognize only tags emitted by checked-in VibeOn delivery code.
    Read-only evidence; does not change the existing deletion policy.
    """
    if not isinstance(labels, dict) or not SHA.fullmatch(revision):
        return None
    recipe = str(labels.get("io.vibeon.recipe-revision", ""))
    if not SHA.fullmatch(recipe):
        return None
    retained = "vibeon-retained:sha256-" + digest.removeprefix("sha256:")
    options = {
        "delivery": "vibeon-delivery:" + revision[:12] + "-" + recipe[:12],
        "release": "vibeon-release:" + revision,
    }
    if not isinstance(tags, list) or len(tags) != 2:
        return None
    for kind, alias in options.items():
        if set(tags) == {retained, alias}:
            expected_digests = {"vibeon-retained@" + digest, alias.split(":",1)[0] + "@" + digest}
            if digests in (None, []) or (isinstance(digests, list) and set(digests) <= expected_digests):
                return kind
    return None

def alias_evidence(digest, revision, tags, digests, labels, docker):
    # Docker RepoDigests may refer to the manifest, not the image/config ID.
    # Resolve only the exact VibeOn-named references; never print other names.
    result = {"exact_tag_pair": None, "digest_refs_verified": False,
              "tag_families": [], "digest_families": []}
    if not isinstance(labels, dict) or not SHA.fullmatch(revision):
        return result
    recipe = str(labels.get("io.vibeon.recipe-revision", ""))
    if not SHA.fullmatch(recipe):
        return result
    retained = "vibeon-retained:sha256-" + digest.removeprefix("sha256:")
    aliases = {"delivery": "vibeon-delivery:" + revision[:12] + "-" + recipe[:12],
               "release": "vibeon-release:" + revision}
    names = SAFE_TAGS | {"vibeon-delivery", "ghcr.io/samaasamaakrasivaa-cell/vibeon"}
    def family(ref, separator):
        name = ref.split(separator, 1)[0]
        return name if name in names else "unknown"
    result["tag_families"] = sorted(family(tag, ":") for tag in (tags or []))
    result["digest_families"] = sorted(family(repo_digest, "@") for repo_digest in (digests or []))
    for kind, alias in aliases.items():
        if tags is None or len(tags) != 2 or set(tags) != {retained, alias}:
            continue
        result["exact_tag_pair"] = kind
        allowed = {retained.split(":")[0], alias.split(":")[0]}
        if any(not re.fullmatch(r"(?:vibeon-retained|vibeon-delivery|vibeon-release)@sha256:[0-9a-f]{64}", rd)
               or rd.split("@",1)[0] not in allowed for rd in (digests or [])):
            return result
        try:
            result["digest_refs_verified"] = all(docker("image", "inspect", "--format", "{{.Id}}", ref) == digest
                                                    for ref in (digests or []))
        except (OSError, subprocess.SubprocessError, UnicodeError, ValueError, TypeError):
            pass
        return result
    return result

# Explicitly scoped to the eight previously observed, registered VibeOn code images.
# Reporting does not authorize deletion or modify the retention guard.
SCOPED_IMAGE_IDS = frozenset({
    "sha256:44250c9ec409923906e9a1751dfe686e5d15dcbce7476a52fbbc1d487ed3123e",
    "sha256:481b4a60097a1a6e88a4fb50baf1662aa1a4e395f4533c6ef6ed467f1ae1b3cd",
    "sha256:7aca5f50e4ef831b2b22fc695dfdaa0e873ca319cdd606f818a0b97662afdc8e",
    "sha256:9882dc04ced98668d2522520ad9c2a321434070dc53555fcf6b67865db6b2b84",
    "sha256:cbfefcc85d744d7f30e71e527d4641102251084640770462615bd0b4c0c02753",
    "sha256:d38aabf3b56a70dc233db28388582684d8f974afe5a9e6847d88d4e3792ec2de",
    "sha256:d8b5fbb36642a9da890e1996d9a9862ec2c395f59091566dc579269f838cb414",
    "sha256:de2fea79592053de51777813356b67c93d43423cff17dc2ddc47eb47af200002",
})
# One-time owner-authorized review of name metadata. The repository is public:
# unknown references are encrypted to the reviewer's ephemeral local key, never
# printed in clear text, never looked up or used to make deletion decisions.
SCOPED_REVIEW_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----\nMIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEArn11FAvqrVd935190cc3\nbFcMg4+spxm0vz9Pr3NC3TCQo2vn1tg6ssTaf82X/IiVO2cxu9nvERhKOel3kBgG\nd1kbmPESgPnGcNoYB7rAD/JmKVrNuJ2Ja+Cndfd0jG0bPTEjDnH2GnsEePfn3X4T\npttdjR1sidehA7ePVxS0eNCwUWAsSmzapTqB3BbrY4p9xAqBMVwfAJOM/1UCqdNI\n+85DK/z9WbCBfIfrgMHaOII5srDa9AkxHw30OxTtG+kbImB6P9LIwwAqASbpTIkl\nMZB6cjA8ZjRsodj25AggesXQrKSInLRNyuEoGTHw8mwQmePQusIB76AMKO+YJeT+\nC+9B/9hRsgeb1RiRg4fvDGLxWtk7NF7fTI5Uzr7CzeQ+GnJUxEJ+eqcLNLhTFPco\njrMD3mcXLfKo5Txe9JyGr4WIfNuIicylhw2SJJHN6H5icLrThSefLreLMLWY8oc0\ntLPHTN5fc4kxkPB4Ri2qg2ShfEXC540VA+7vLoOJMaz7AgMBAAE=\n-----END PUBLIC KEY-----\n".encode("ascii")

def sealed_review_ref(ref):
    if len(ref) > 256 or not re.fullmatch(
        r"(?:[a-z0-9][a-z0-9._-]*(?::[0-9]{1,5})?/)*[a-z0-9][a-z0-9._-]*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[0-9a-f]{64})", ref):
        return None
    try:
        fd = os.memfd_create("vibeon-review-public-key", os.MFD_CLOEXEC)
        try:
            os.write(fd, SCOPED_REVIEW_PUBLIC_KEY)
            os.lseek(fd, 0, os.SEEK_SET)
            sealed = subprocess.run(
                ["openssl", "pkeyutl", "-encrypt", "-pubin", "-inkey", f"/proc/self/fd/{fd}",
                 "-pkeyopt", "rsa_padding_mode:oaep", "-pkeyopt", "rsa_oaep_md:sha256",
                 "-pkeyopt", "rsa_mgf1_md:sha256"], input=ref.encode("ascii"),
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=5, check=True, pass_fds=(fd,),
            ).stdout
            if len(sealed) != 384:
                return None
            return base64.b64encode(sealed).decode("ascii")
        finally:
            os.close(fd)
    except (OSError, subprocess.SubprocessError, ValueError, UnicodeError):
        return None

def scoped_reference_report(d, tags, digests, docker):
    """Name metadata from inspected images; unknown names are sealed only for the eight approved IDs.

    Unknown names are never printed in clear text, resolved or deemed eligible.
    """
    report = {"refs": [], "all_scoped": False, "all_resolve_to_image": False}
    refs = list(dict.fromkeys((tags or []) + (digests or [])))
    def accepted(ref):
        # Explicit canonical VibeOn repositories, including Docker's
        # library qualification, and internal image-ID reference names.
        if re.fullmatch(r"(?:docker\.io/library/|library/)?vibeon(?:[-_][a-z0-9]+)*:(?:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127})", ref):
            return "vibeon_name"
        if re.fullmatch(r"(?:docker\.io/library/|library/)?vibeon(?:[-_][a-z0-9]+)*@sha256:[0-9a-f]{64}", ref):
            return "vibeon_digest"
        if re.fullmatch(r"ghcr\.io/samaasamaakrasivaa-cell/vibeon(?::[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}|@sha256:[0-9a-f]{64})", ref):
            return "vibeon_registry"
        if ref == d or re.fullmatch(r"(?:moby-dangling@|sha256@)sha256:[0-9a-f]{64}", ref):
            return "docker_internal"
        return None
    for ref in refs:
        kind = accepted(ref)
        entry = {"kind": kind or "unrecognized", "ref": ref if kind else None}
        if not kind and d in SCOPED_IMAGE_IDS:
            entry["sealed_ref"] = sealed_review_ref(ref)
        report["refs"].append(entry)
    if not refs or any(row["kind"] == "unrecognized" for row in report["refs"]):
        return report
    report["all_scoped"] = True
    try:
        report["all_resolve_to_image"] = all(
            docker("image", "inspect", "--format", "{{.Id}}", ref) == d for ref in refs
        )
    except (OSError, subprocess.SubprocessError, UnicodeError, ValueError, TypeError):
        pass
    return report

def classify_image(d, docker, inspect_image, protected, history, unique):
    # A failed or ambiguous individual image is never a deletion candidate.
    # Report only allowlisted reasons; do not log exceptional host metadata.
    row = {"id": d, "revision": None, "classification": "unclassified",
           "registered": d in history, "container_refs": None, "tag_count": None,
           "all_vibeon_tags": False, "retained_tag": False,
           "logical_bytes": None, "unique_approx": unique.get(d), "known_delivery_alias_pair": None, "repo_digest_count": None, "exact_tag_pair": None, "digest_refs_verified": False, "tag_families": [], "digest_families": []}
    try:
        size = docker("image", "inspect", "--format", "{{.Size}}", d)
        if size.isdecimal():
            row["logical_bytes"] = int(size)
    except (OSError, subprocess.SubprocessError, UnicodeError, ValueError):
        pass
    try:
        found, tags, digests, labels = inspect_image(docker, d)
        if found != d:
            row["classification"] = "unclassified_image_id"
            return row
        if (tags is not None and (not isinstance(tags, list) or not all(isinstance(t, str) for t in tags))) or (digests is not None and (not isinstance(digests, list) or not all(isinstance(t, str) for t in digests))) or (labels is not None and not isinstance(labels, dict)):
            row["classification"] = "unclassified_metadata"
            return row
        revision = str((labels or {}).get("org.opencontainers.image.revision", ""))
        row.update(revision=revision if SHA.fullmatch(revision) else None,
                   known_delivery_alias_pair=known_alias_pair(d, revision, tags, digests, labels), repo_digest_count=len(digests or []),
                   tag_count=len(tags or []), all_vibeon_tags=all(t.split(":",1)[0] in SAFE_TAGS for t in (tags or [])),
                   retained_tag=("vibeon-retained:sha256-" + d.removeprefix("sha256:")) in (tags or []))
    except (OSError, subprocess.SubprocessError, UnicodeError, ValueError, TypeError, RuntimeError):
        row["classification"] = "unclassified_metadata"
        return row
    try:
        containers = len(docker("ps","--all","--quiet","--filter","ancestor="+d).splitlines())
        row["container_refs"] = containers
        row.update(alias_evidence(d, revision, tags, digests, labels, docker))
    except (OSError, subprocess.SubprocessError, UnicodeError, ValueError, TypeError):
        row["classification"] = "unclassified_container_refs"
        return row
    reason = eligible_reason(d, revision, tags, digests, labels, containers, protected, history)
    # If size is unavailable, still explain protected/unregistered rows,
    # but never nominate an image for deletion without a measured size.
    row["classification"] = ("unclassified_size" if reason == "eligible_exact_retained_tag" and row["logical_bytes"] is None else reason)
    if d in SCOPED_IMAGE_IDS and reason == "extra_or_missing_tag" and not containers:
        row["scoped_reference_report"] = scoped_reference_report(d, tags, digests, docker)
    return row

def unique_sizes(lines, image_ids):
    # Docker reports shared/unique sizes rounded. Never disclose non-VibeOn rows.
    out = {}
    for line in lines.splitlines():
        if line.startswith("Containers space usage:"):
            break
        m = re.search(r"\s([0-9a-f]{12,64})\s+.*?\s([0-9.]+(?:B|kB|KB|MB|GB|TB))\s+([0-9.]+(?:B|kB|KB|MB|GB|TB))\s+([0-9.]+(?:B|kB|KB|MB|GB|TB))\s+([0-9]+)\s*$", line)
        if not m:
            continue
        hits = [i for i in image_ids if i.removeprefix("sha256:").startswith(m[1])]
        if len(hits) == 1:
            if hits[0] in out and out[hits[0]] != m[4]:
                out[hits[0]] = None
            else:
                out[hits[0]] = m[4]
    return out

def backup_tables(backup):
    p = backup.path / "database.dump"
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        toc = docker("exec", "-i", "vibeon-db-1", "pg_restore", "--list", stdin=stream, timeout=50)
    tables = {t for t in REQUIRED_TABLES if re.search(r"TABLE DATA public \"?" + re.escape(t) + r"\"?(?:\s|$)", toc)}
    return tables == REQUIRED_TABLES

def copy_counts(lines):
    """Count pg_restore COPY rows; never retain or log a row's contents."""
    totals = {t: 0 for t in REQUIRED_TABLES}
    seen = set()
    table = None
    columns = []
    reviews = done = 0
    for line in lines:
        line = line.rstrip(b"\r\n")
        if table is None:
            m = re.fullmatch(rb'COPY public\."?(LessonInstance|Answer|Homework|LessonTemplate|Task)"? \((.+)\) FROM stdin;', line)
            if m:
                table = m[1].decode("ascii")
                if table in seen:
                    raise ValueError("duplicate copy section")
                seen.add(table)
                columns = [x.strip().strip(b'"') for x in m[2].split(b",")]
                if table == "Answer" and b"teacherReview" not in columns:
                    raise ValueError("review column missing")
                if table == "LessonInstance" and b"status" not in columns:
                    raise ValueError("status column missing")
        elif line == b"\\.":
            table = None
            columns = []
        else:
            fields = line.split(b"\t")
            if len(fields) != len(columns):
                raise ValueError("copy row width invalid")
            totals[table] += 1
            if table == "Answer" and fields[columns.index(b"teacherReview")] != b"\\N":
                reviews += 1
            if table == "LessonInstance" and fields[columns.index(b"status")] == b"DONE":
                done += 1
    if table is not None or seen != REQUIRED_TABLES:
        raise ValueError("incomplete copy inventory")
    return dict(lessons=totals["LessonInstance"], done_lessons=done, answers=totals["Answer"],
                teacher_reviews=reviews, homework=totals["Homework"], templates=totals["LessonTemplate"], tasks=totals["Task"])

def backup_counts(backup):
    # Data stays in the server subprocess. Only counts cross the SSH boundary.
    import signal
    p = backup.path / "database.dump"
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW)
    cmd = ["docker", "exec", "-i", "vibeon-db-1", "pg_restore", "--data-only", "--schema=public", "--file=-"]
    cmd.extend("--table=" + t for t in sorted(REQUIRED_TABLES))
    with os.fdopen(fd, "rb") as stream:
        proc = subprocess.Popen(cmd, stdin=stream, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        def alarm(signum, frame):
            raise TimeoutError("backup aggregate verification timed out")
        previous = signal.signal(signal.SIGALRM, alarm)
        signal.alarm(90)
        try:
            with proc.stdout:
                counted = copy_counts(proc.stdout)
            if proc.wait(timeout=5):
                raise ValueError("restore list failed")
            return counted
        finally:
            signal.alarm(0)
            signal.signal(signal.SIGALRM, previous)
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)

def mounts_match(container, volume, destination):
    rows = json.loads(docker("inspect", "--format", "{{json .Mounts}}", container))
    matches = [r for r in rows if r.get("Destination") == destination]
    return len(matches) == 1 and matches[0].get("Type") == "volume" and matches[0].get("Name") == volume and matches[0].get("RW") is True

def inspect():
    # Workspace's deployed and previously reviewed release tooling. No new credentials,
    # DB writes, filesystem writes, Docker changes, or live-user content are read.
    phase("module_bundle")
    import release_capacity as cap
    import release_retention as ret
    phase("release_lock")
    if not (ROOT / ".release.lock").is_file() or (ROOT / ".release.lock").is_symlink():
        raise ValueError("release lock unavailable")
    with cap.release_lock(ROOT, create=False):
        phase("release_identity")
        journal = ret.load_json(ROOT / "release-state.json")
        override = ret.load_json(ROOT / "release-image.json")["services"]["app"]
        live = docker("inspect", "--format", "{{.Image}} {{.State.Running}}", "vibeon-app-1").split()
        if len(live) != 2 or live[1] != "true" or not DIGEST.fullmatch(live[0]):
            raise ValueError("running image unavailable")
        image = live[0]
        rev = docker("image", "inspect", "--format", '{{index .Config.Labels "org.opencontainers.image.revision"}}', image)
        if not SHA.fullmatch(rev) or override.get("image") != image or override.get("environment", {}).get("APP_VERSION") != rev:
            raise ValueError("running release mismatch")
        if journal.get("schema_version") != 1 or journal.get("status") not in ("released", "rolled_back", "unchanged"):
            raise ValueError("release journal invalid")
        expected = (journal.get("image"), journal.get("sha")) if journal["status"] == "released" else (journal.get("rollback_image"), journal.get("rollback_sha"))
        if expected != (image, rev):
            raise ValueError("release journal mismatch")
        protected = {image, journal["previous_image"], journal["rollback_image"]}
        if not all(DIGEST.fullmatch(i) for i in protected):
            raise ValueError("protected image malformed")
        phase("persistent_volumes")
        if not mounts_match("vibeon-app-1", "vibeon_uploads", "/app/uploads") or not mounts_match("vibeon-db-1", "vibeon_pgdata", "/var/lib/postgresql/data"):
            raise ValueError("persistent volume mismatch")
        phase("backup_receipt")
        backups, _, backup_images = ret.full_backup_plan(ROOT)
        protected |= backup_images
        phase("backup_checksum")
        if not backups or not ret.confirm_replacements(backups, count=1):
            raise ValueError("latest verified backup invalid")
        phase("backup_toc")
        if not backup_tables(backups[0]):
            raise ValueError("latest verified backup invalid")
        phase("backup_aggregate_counts")
        recovered_counts = backup_counts(backups[0])
        phase("recovery_images")
        for i in protected:
            if docker("image", "inspect", "--format", "{{.Id}}", i) != i:
                raise ValueError("recovery image unavailable")
        phase("retention_inventory")
        history_rows = ret.load_json(ROOT / "release-image-retention.json")
        history = {r["image"]: r["sha"] for r in history_rows}
        if len(history) != len(history_rows) or not all(DIGEST.fullmatch(i) and SHA.fullmatch(v) for i,v in history.items()):
            raise ValueError("release history malformed")
        tagged = docker("image", "ls", "--no-trunc", "--quiet", "--filter", "reference=vibeon-retained:*").splitlines()
        labelled = docker("image", "ls", "--no-trunc", "--quiet", "--filter", "label=io.vibeon.recipe-revision").splitlines()
        observed = set(tagged)|set(labelled)|protected
        if not all(DIGEST.fullmatch(i) for i in observed):
            raise ValueError("image inventory malformed")
        try:
            unique = unique_sizes(docker("system", "df", "-v", timeout=45), observed)
        except (OSError, subprocess.SubprocessError, UnicodeError):
            unique = {}
        phase("image_classification")
        rows = []
        for d in sorted(observed):
            row = classify_image(d, docker, ret.inspect_image, protected, history, unique)
            row.update(live=d == image, previous=d == journal["previous_image"],
                       pinned=history.get(d) in ret.PINS,
                       rollback=d == journal["rollback_image"], backup_image=d in backup_images)
            rows.append(row)
        classification_errors = sum(row["classification"].startswith("unclassified") for row in rows)
        phase("capacity_budget")
        db, uploads, backup_path, stores = cap.inventory(ROOT)
        before = cap.budget(db, uploads, backup_path, stores, 0, 1)
        forecast = cap.budget(db, uploads, backup_path, stores, ARCHIVE_BYTES, 1)
        # Counts only. The SQL contains no payload lookup and uses a read-only transaction.
        sql = 'SELECT (SELECT count(*) FROM "LessonInstance"), (SELECT count(*) FROM "LessonInstance" WHERE "status"=\'DONE\'), (SELECT count(*) FROM "Answer"), (SELECT count(*) FROM "Answer" WHERE "teacherReview" IS NOT NULL), (SELECT count(*) FROM "Homework");'
        phase("live_aggregate_counts")
        counts = docker("exec", "-e", "PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=10000", "vibeon-db-1", "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-U", "vibeon", "-d", "vibeon", "-c", sql).split("|")
        if len(counts) != 5 or any(not n.isdecimal() for n in counts):
            raise ValueError("history count invalid")
        return {"status":"read_only", "revision":rev, "persistent_volumes_confirmed":True,
                "verified_full_backup_count":len(backups), "latest_backup_checksum_and_toc_ok":True,
                "latest_backup_history_counts": recovered_counts, "latest_backup_utc":backups[0].timestamp.isoformat(), "latest_backup_bytes":backups[0].bytes,
                "db_bytes":db, "uploads_bytes":uploads, "floor_margin_bytes":before["minimum_space_margin_bytes"],
                "archive_bytes":ARCHIVE_BYTES, "projected_margin_bytes":forecast["minimum_space_margin_bytes"], 
                "counts":dict(zip(("lessons","done_lessons","answers","teacher_reviews","homework"),map(int,counts))),
                "inventory_complete":classification_errors == 0, "classification_errors":classification_errors, "images":rows}

if __name__ == "__main__":
    try:
        print(json.dumps(inspect(),sort_keys=True))
    except Exception:
        # Deliberately avoid exception messages; they can include arbitrary host metadata.
        print(json.dumps({"status":"unavailable","phase":PHASE}, sort_keys=True))
        sys.exit(1)
