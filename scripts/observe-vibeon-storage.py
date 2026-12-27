"""VibeOn disk inventory; explicit one-time scoped cleanup only in manual mode."""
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


# Owner-approved one-time operation: exactly eight previously registered old
# VibeOn code images. Hashes bind the reviewed tag/digest set without exposing
# server-local alias names. No wildcards, force, prune, tag pulls, or volumes.
SCOPED_CLEANUP_TARGETS = {
    "sha256:44250c9ec409923906e9a1751dfe686e5d15dcbce7476a52fbbc1d487ed3123e": ("3cbb3ecaafc6a120a11acf361d34394f225a02cd", frozenset({
        "969610fcb01dc68dde38a19de3668aa5799267fc4ad4cc8914397ab6f538541d",
        "7a3e3696a84bb08f59ff7fcb5e38ef16a076301e0668a67255ec84d576d2bf9f",
        "acd9b6f423c9719054f5734030d994dbd416da6f5ad1cbafb5dd0ad85a1eab8d",
        "2572733a412b73cb519a7289f4c50ab458068245ad7b9f6eee57369311ba5ade",
    })),
    "sha256:481b4a60097a1a6e88a4fb50baf1662aa1a4e395f4533c6ef6ed467f1ae1b3cd": ("6b5e057f74a2fb752badd745e09fa096231adf9d", frozenset({
        "c2f2931cc9f51a41439468ec4719a00b7e162731028fbf75969f12877abbfedb",
        "cff1e4a8f9809751516d4a9383546a63068711a20bb465fe185cc720220ec909",
        "a928cf94b28962da366e7b4a8e44ce5c02e7162bfaf8c6afc4e51345a99903e0",
        "8c88655d609bb2b4a95db7e6e8d51b103c65f1c4ef3dd909b37e4b79aef51f3e",
    })),
    "sha256:7aca5f50e4ef831b2b22fc695dfdaa0e873ca319cdd606f818a0b97662afdc8e": ("4dbacb5adbee894dd2e23abf06395bd0928a1778", frozenset({
        "e18c83ef695c6c7ed0f92577d2dae227f5ea5313fdab6bd66e4ac5e84d954b41",
        "7c48bd88338142d5a87a6ea56c35e4c5aaf54fcdaa5d531453555efc7ee5a467",
        "08af929f57e5d428132d161566532a1d184f62fcaf61b0a743c082c0d79a1602",
        "9db9478dc49587f46645a041c107a195549e1a8b08152e2ebedfc4fd60821bc8",
    })),
    "sha256:9882dc04ced98668d2522520ad9c2a321434070dc53555fcf6b67865db6b2b84": ("4ffb2f99c5594775d052f7ed8203fa89b300cafc", frozenset({
        "35849c9d764f65c5999f5e8c7e68fd627b9488559d8ebd033bcdcbc92295f2df",
        "30276a21c694bbbf3c88386f9103fb5c24aad0184203b2570a65fbce48a8ab36",
        "2036f39c249fe8d7d2bf2d119fc8c1164d5258051ddc71e6ea3f8b40aae5dff1",
        "dee6ae32581fafbd505b3d0bf115c835a30ed2bd725644af215167c6f216684e",
    })),
    "sha256:cbfefcc85d744d7f30e71e527d4641102251084640770462615bd0b4c0c02753": ("761d508ba334157c589daa2c65586e52c928fbac", frozenset({
        "132a44c29e60febfbe1fbee12853c222f4e1c93e8355b0f6b4b78f6fc3505c54",
        "87bfd87ace69ba1081d749443f766ddf0142a364518f8a92f4b421b1e0142c76",
        "a5a456d1aceaea6b6b03a17d83f3ecfe4afe20757f1fa35c4c847243b48b1631",
        "448c1d79a47c6956eaae52ad5a9b0ee645d7c7abb57e9368ec4626e4b4fb246f",
    })),
    "sha256:d38aabf3b56a70dc233db28388582684d8f974afe5a9e6847d88d4e3792ec2de": ("53e53e6b4c4d070070cf833a87e037fc99697aca", frozenset({
        "3e890c0d9b50a626923dfdfc3baf1ae0537caa89f09dcacf7e7b8fe1948a7301",
        "72318f83039db64668f84daaf0b2e4ba4ef04ef89ca91f802972d9e918fa187b",
        "3a7750b6c917f52ae3df8df2638ba475dc756d42f1189e17f3332df9e80ad4ea",
        "1c5d584e661574645507370f2803394e662c46e787a3e42c1fd16cbb47eb2afe",
    })),
    "sha256:d8b5fbb36642a9da890e1996d9a9862ec2c395f59091566dc579269f838cb414": ("1cd46197a5d569a8d45fc7e2e0b81a4206eaacfe", frozenset({
        "af5a8cbd0edab70379abea1edc0c09093af3a382356eb63b79857eedfd7026e9",
        "ca75ca73e19b20f8926ede0dc0f3ecde88321be5c336d91da401456d0a5e9e5f",
        "294016dac49ccd0e52a88862b0b109cba75d551549c41f1a9b151c386f7d68ec",
        "74c63e6f88f0e6faa7585b07cb65ffedddc9ee8d5f14b1664a9bcf705aae89a8",
    })),
    "sha256:de2fea79592053de51777813356b67c93d43423cff17dc2ddc47eb47af200002": ("3754affc3dbd986ea6dc2ae52989966bbff0b3fe", frozenset({
        "025db3231de48e74122e8670349a77d57ed35d2191ad19be62ca4087a020a268",
        "f0006fbb69a6f532ea17298bcf3d32798e94a87e754e3c437b5a8ada21d0af8d",
        "475e2611174249cddff7712cd35bc85b3466a6a29a8587b07aff94b14a9ddc50",
        "2f1147ee9fdb5219b04dd150d54797cab37478e49bffced79516561576bf44a0",
    })),
}
def ref_hash(ref):
    import hashlib
    return hashlib.sha256(ref.encode("ascii")).hexdigest()

def scoped_cleanup_plan(d, docker, inspect_image, protected, history, pins, expected, *, after_alias=False):
    revision, ref_hashes = expected[d]
    if d in protected or history.get(d) != revision or revision in pins:
        raise ValueError("protected_or_unregistered")
    found, tags, digests, labels = inspect_image(docker, d)
    if found != d or not isinstance(labels, dict) or labels.get("org.opencontainers.image.revision") != revision or not SHA.fullmatch(str(labels.get("io.vibeon.recipe-revision", ""))):
        raise ValueError("image_identity")
    if not isinstance(tags, list) or not isinstance(digests, list) or not all(isinstance(x, str) for x in tags + digests):
        raise ValueError("invalid_references")
    retained = "vibeon-retained:sha256-" + d.removeprefix("sha256:")
    refs = tags + digests
    hashes = {ref_hash(r) for r in refs}
    if len(hashes) != len(refs) or retained not in tags:
        raise ValueError("duplicate_or_missing_reference")
    if after_alias:
        if tags != [retained] or not hashes <= ref_hashes:
            raise ValueError("references_changed_after_first_removal")
    elif len(tags) != 2 or len(digests) != 2 or hashes != ref_hashes:
        raise ValueError("references_changed")
    # Only touch reference names whose exact hashes were approved.
    if any(docker("image", "inspect", "--format", "{{.Id}}", r) != d for r in refs):
        raise ValueError("reference_identity")
    if docker("ps", "--all", "--quiet", "--filter", "ancestor=" + d):
        raise ValueError("container_reference")
    return (None if after_alias else next(r for r in tags if r != retained), retained)

def scoped_cleanup(docker, inspect_image, verify_protected, confirm_absent, history, pins, expected):
    # Verify the complete set before making any change. Recheck each image
    # and recovery set immediately before every individual untag.
    protected = verify_protected()
    plans = {d: scoped_cleanup_plan(d, docker, inspect_image, protected, history, pins, expected) for d in sorted(expected)}
    removed = []
    for d, (alias, retained) in plans.items():
        if scoped_cleanup_plan(d, docker, inspect_image, verify_protected(), history, pins, expected) != (alias, retained):
            raise ValueError("plan_changed")
        docker("image", "rm", "--no-prune", alias)
        scoped_cleanup_plan(d, docker, inspect_image, verify_protected(), history, pins, expected, after_alias=True)
        docker("image", "rm", "--no-prune", retained)
        if not confirm_absent(d):
            raise ValueError("removal_unconfirmed")
        removed.append(d)
        print(json.dumps({"status":"scoped_image_removed","id":d}, sort_keys=True), flush=True)
        verify_protected()
    return removed

def image_absent(d):
    # Confirm only the exact scoped image and distinguish absence from a
    # daemon/connection failure. No stderr is emitted.
    p = subprocess.run(["docker", "image", "inspect", "--format", "{{.Id}}", d],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=45)
    if p.returncode != 1 or p.stdout.strip() or not re.search(rb"No such image(?:[: ]|$)", p.stderr, re.I):
        return False
    docker("version", "--format", "{{.Server.Version}}")
    return True

def live_counts():
    sql = 'SELECT (SELECT count(*) FROM "LessonInstance"), (SELECT count(*) FROM "LessonInstance" WHERE "status"=\'DONE\'), (SELECT count(*) FROM "Answer"), (SELECT count(*) FROM "Answer" WHERE "teacherReview" IS NOT NULL), (SELECT count(*) FROM "Homework"), (SELECT count(*) FROM "LessonTemplate"), (SELECT count(*) FROM "Task");'
    counts = docker("exec", "-e", "PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=10000", "vibeon-db-1", "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-U", "vibeon", "-d", "vibeon", "-c", sql).split("|")
    if len(counts) != 7 or any(not n.isdecimal() for n in counts):
        raise ValueError("history count invalid")
    return dict(zip(("lessons","done_lessons","answers","teacher_reviews","homework","templates","tasks"),map(int,counts)))

def inventory_scope(cleanup, docker, protected):
    # Scoped retirement must not inspect or depend on any image outside the
    # explicit eight targets. Recovery images are checked separately before
    # and throughout the operation; broad inventory remains read-only.
    if cleanup:
        return set(SCOPED_IMAGE_IDS), {}
    tagged = docker("image", "ls", "--no-trunc", "--quiet", "--filter", "reference=vibeon-retained:*").splitlines()
    labelled = docker("image", "ls", "--no-trunc", "--quiet", "--filter", "label=io.vibeon.recipe-revision").splitlines()
    observed = set(tagged)|set(labelled)|protected
    if not all(DIGEST.fullmatch(i) for i in observed):
        raise ValueError("image inventory malformed")
    try:
        unique = unique_sizes(docker("system", "df", "-v", timeout=45), observed)
    except (OSError, subprocess.SubprocessError, UnicodeError):
        unique = {}
    return observed, unique

def inspect(cleanup=False):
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
        observed, unique = inventory_scope(cleanup, docker, protected)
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
        phase("live_aggregate_counts")
        counts = live_counts()
        if cleanup:
            import datetime
            phase("scoped_cleanup_guards")
            if set(SCOPED_CLEANUP_TARGETS) != SCOPED_IMAGE_IDS or not SCOPED_IMAGE_IDS <= observed:
                raise ValueError("scope_mismatch")
            if classification_errors:
                raise ValueError("scoped_inventory_mismatch")
            if counts != recovered_counts:
                print(json.dumps({"status":"scoped_history_mismatch","live_counts":counts,
                                  "backup_counts":recovered_counts}, sort_keys=True), flush=True)
                raise ValueError("history_changed_since_backup")
            now = datetime.datetime.now(datetime.timezone.utc)
            if not backups[0].timestamp <= now <= backups[0].timestamp + datetime.timedelta(hours=24):
                raise ValueError("backup_not_fresh")
            backup_identity = (backups[0].path, backups[0].timestamp, backups[0].image)
            def verify_protected():
                current = ret.load_json(ROOT / "release-state.json")
                config = ret.load_json(ROOT / "release-image.json")["services"]["app"]
                if current != journal or config != override or docker("inspect", "--format", "{{.Image}} {{.State.Running}}", "vibeon-app-1").split() != live:
                    raise ValueError("release_changed")
                if not mounts_match("vibeon-app-1", "vibeon_uploads", "/app/uploads") or not mounts_match("vibeon-db-1", "vibeon_pgdata", "/var/lib/postgresql/data"):
                    raise ValueError("persistent_volume_changed")
                b, _, recovery = ret.full_backup_plan(ROOT)
                if not b or (b[0].path,b[0].timestamp,b[0].image) != backup_identity or recovery != backup_images:
                    raise ValueError("backup_changed")
                if ret.load_json(ROOT / "release-image-retention.json") != history_rows:
                    raise ValueError("retention_changed")
                if any(docker("image", "inspect", "--format", "{{.Id}}", i) != i for i in protected):
                    raise ValueError("recovery_image_missing")
                return protected
            phase("scoped_cleanup")
            removed = scoped_cleanup(docker, ret.inspect_image, verify_protected, image_absent, history, ret.PINS, SCOPED_CLEANUP_TARGETS)
            phase("scoped_cleanup_postcheck")
            verify_protected()
            final_counts = live_counts()
            if any(final_counts[k] < counts[k] for k in counts) or not ret.confirm_replacements(backups, count=1) or not backup_tables(backups[0]):
                raise ValueError("postcheck_failed")
            db2, uploads2, backup_path2, stores2 = cap.inventory(ROOT)
            after = cap.budget(db2, uploads2, backup_path2, stores2, 0, 1)
            after_forecast = cap.budget(db2, uploads2, backup_path2, stores2, ARCHIVE_BYTES, 1)
            return {"status":"scoped_cleanup_complete", "removed":removed, "revision":rev,
                    "history_before":counts, "history_after":final_counts,
                    "backup_counts":recovered_counts, "backup_checksum_and_toc_ok":True,
                    "persistent_volumes_confirmed":True, "protected_images_confirmed":True,
                    "floor_margin_before":before["minimum_space_margin_bytes"],
                    "floor_margin_after":after["minimum_space_margin_bytes"],
                    "projected_margin_after":after_forecast["minimum_space_margin_bytes"]}
        return {"status":"read_only", "revision":rev, "persistent_volumes_confirmed":True,
                "verified_full_backup_count":len(backups), "latest_backup_checksum_and_toc_ok":True,
                "latest_backup_history_counts": recovered_counts, "latest_backup_utc":backups[0].timestamp.isoformat(), "latest_backup_bytes":backups[0].bytes,
                "db_bytes":db, "uploads_bytes":uploads, "floor_margin_bytes":before["minimum_space_margin_bytes"],
                "archive_bytes":ARCHIVE_BYTES, "projected_margin_bytes":forecast["minimum_space_margin_bytes"], 
                "counts":counts,
                "inventory_complete":classification_errors == 0, "classification_errors":classification_errors, "images":rows}

if __name__ == "__main__":
    try:
        if sys.argv[1:] not in ([], ["--cleanup-scoped-legacy"]):
            raise ValueError("unsupported mode")
        print(json.dumps(inspect(cleanup=sys.argv[1:] == ["--cleanup-scoped-legacy"]),sort_keys=True))
    except Exception as error:
        # Only fixed guard codes; arbitrary host metadata is never emitted.
        safe = {"protected_or_unregistered","image_identity","invalid_references","duplicate_or_missing_reference","references_changed_after_first_removal","references_changed","reference_identity","container_reference","plan_changed","removal_unconfirmed","scope_mismatch","scoped_inventory_mismatch","history_changed_since_backup","backup_not_fresh","release_changed","persistent_volume_changed","backup_changed","retention_changed","recovery_image_missing","postcheck_failed"}
        reason = str(error) if isinstance(error, ValueError) and str(error) in safe else "guard_or_docker_failure"
        print(json.dumps({"status":"unavailable","phase":PHASE,"reason":reason}, sort_keys=True))
        sys.exit(1)
