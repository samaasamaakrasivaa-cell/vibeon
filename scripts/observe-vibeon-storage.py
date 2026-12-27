"""VibeOn-only read-only disk inventory. Never removes or changes anything."""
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

def mounts_match(container, volume, destination):
    rows = json.loads(docker("inspect", "--format", "{{json .Mounts}}", container))
    matches = [r for r in rows if r.get("Destination") == destination]
    return len(matches) == 1 and matches[0].get("Type") == "volume" and matches[0].get("Name") == volume and matches[0].get("RW") is True

def inspect():
    # Workspace's deployed and previously reviewed release tooling. No new credentials,
    # DB writes, filesystem writes, Docker changes, or live-user content are read.
    sys.path.insert(0, str(ROOT))
    import release_capacity as cap
    import release_retention as ret
    if not (ROOT / ".release.lock").is_file() or (ROOT / ".release.lock").is_symlink():
        raise ValueError("release lock unavailable")
    with cap.release_lock(ROOT, create=False):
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
        if not mounts_match("vibeon-app-1", "vibeon_uploads", "/app/uploads") or not mounts_match("vibeon-db-1", "vibeon_pgdata", "/var/lib/postgresql/data"):
            raise ValueError("persistent volume mismatch")
        backups, _, backup_images = ret.full_backup_plan(ROOT)
        protected |= backup_images
        if not backups or not ret.confirm_replacements(backups, count=1) or not backup_tables(backups[0]):
            raise ValueError("latest verified backup invalid")
        for i in protected:
            if docker("image", "inspect", "--format", "{{.Id}}", i) != i:
                raise ValueError("recovery image unavailable")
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
        rows = []
        for d in sorted(observed):
            found, tags, digests, labels = ret.inspect_image(docker, d)
            if found != d:
                raise ValueError("image ID mismatch")
            revision = str((labels or {}).get("org.opencontainers.image.revision", ""))
            # Only count references; never print arbitrary tag names or container IDs.
            containers = len(docker("ps","--all","--quiet","--filter","ancestor="+d).splitlines())
            size = docker("image", "inspect", "--format", "{{.Size}}", d)
            if not size.isdecimal():
                raise ValueError("image size unavailable")
            reason = eligible_reason(d, revision, tags, digests, labels, containers, protected, history)
            tags = tags or []
            rows.append({"id": d, "revision": revision if SHA.fullmatch(revision) else None,
                         "classification": reason, "registered": d in history, "container_refs": containers,
                         "tag_count": len(tags), "all_vibeon_tags": all(t.split(":",1)[0] in SAFE_TAGS for t in tags),
                         "retained_tag": ("vibeon-retained:sha256-" + d.removeprefix("sha256:")) in tags,
                         "logical_bytes": int(size), "unique_approx": unique.get(d),
                         "live": d == image, "previous": d == journal["previous_image"], "rollback": d == journal["rollback_image"], "backup_image": d in backup_images})
        db, uploads, backup_path, stores = cap.inventory(ROOT)
        before = cap.budget(db, uploads, backup_path, stores, 0, 1)
        forecast = cap.budget(db, uploads, backup_path, stores, ARCHIVE_BYTES, 1)
        # Counts only. The SQL contains no payload lookup and uses a read-only transaction.
        sql = 'SELECT (SELECT count(*) FROM "LessonInstance"), (SELECT count(*) FROM "LessonInstance" WHERE "status"=\'DONE\'), (SELECT count(*) FROM "Answer"), (SELECT count(*) FROM "Answer" WHERE "teacherReview" IS NOT NULL), (SELECT count(*) FROM "Homework");'
        counts = docker("exec", "-e", "PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=10000", "vibeon-db-1", "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-U", "vibeon", "-d", "vibeon", "-c", sql).split("|")
        if len(counts) != 5 or any(not n.isdecimal() for n in counts):
            raise ValueError("history count invalid")
        return {"status":"read_only", "revision":rev, "persistent_volumes_confirmed":True,
                "verified_full_backup_count":len(backups), "latest_backup_checksum_and_toc_ok":True,
                "latest_backup_utc":backups[0].timestamp.isoformat(), "latest_backup_bytes":backups[0].bytes,
                "db_bytes":db, "uploads_bytes":uploads, "floor_margin_bytes":before["minimum_space_margin_bytes"],
                "archive_bytes":ARCHIVE_BYTES, "projected_margin_bytes":forecast["minimum_space_margin_bytes"], 
                "counts":dict(zip(("lessons","done_lessons","answers","teacher_reviews","homework"),map(int,counts))),
                "images":rows}

if __name__ == "__main__":
    try:
        print(json.dumps(inspect(),sort_keys=True))
    except Exception:
        # Deliberately avoid exception messages; they can include arbitrary host metadata.
        print('{"status":"unavailable","reason":"read_only_inventory_or_verification_failed"}')
        sys.exit(1)
