#!/usr/bin/env python3
"""Run the trusted VibeOn revision in a new local, offline Docker lab."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import signal
import subprocess as sp
import sys
import tarfile
import tempfile
import time

HERE = Path(__file__).resolve().parent
NODE = "node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb"
PG = "postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d"
ENGINE = "/app/node_modules/@prisma/engines/"
PROXY = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "FTP_PROXY")
PHASE = "checks"


def report(msg):
    print(time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), msg, flush=True)


def require(ok):
    if not ok:
        raise RuntimeError("guard")


def command(*args, cwd=None, env=None, timeout=180, output=sp.PIPE):
    return sp.run(args, cwd=cwd, env=env, timeout=timeout, check=True,
                  stdin=sp.DEVNULL, stdout=output, stderr=sp.DEVNULL).stdout


def docker(*args, **kwargs):
    return command("docker", *args, **kwargs)


def inspect(cid):
    return json.loads(docker("inspect", "--type", "container", cid))[0]


def check_policy(info, network):
    h = info["HostConfig"]
    require(network == "none" or re.fullmatch("container:[a-f0-9]{64}", network))
    require(h["NetworkMode"] == network and not h["Privileged"] and h["ReadonlyRootfs"])
    require(not h["PortBindings"] and not h["PublishAllPorts"] and not h["CapAdd"])
    require(h["CapDrop"] == ["ALL"] and h["LogConfig"]["Type"] == "none")
    require(info["Config"]["User"].split(":")[0] not in ("", "root", "0"))
    require("no-new-privileges" in h["SecurityOpt"])


@contextlib.contextmanager
def container(network, *args):
    # No inherited Docker client proxy (including authenticated proxy URLs).
    flags = [opt for key in PROXY for name in (key, key.lower()) for opt in ("-e", name+"=")]
    cid = docker("create", "--rm", "--network", network, "--read-only", "--cap-drop", "ALL",
                 "--security-opt", "no-new-privileges", "--log-driver", "none", "--pids-limit", "384",
                 "--tmpfs", "/tmp:rw,nosuid,nodev,size=384m,mode=1777", *flags, *args).decode().strip()
    require(re.fullmatch("[0-9a-f]{64}", cid))
    try:
        check_policy(inspect(cid), network)
        yield cid
    finally:
        # Only the full IDs allocated above, never remove by service name, label or port.
        sp.run(["docker", "rm", "-fv", cid], stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=45)
        # --rm can already be dismantling namespaces when the client detaches.
        for _ in range(20):
            if not docker("ps", "-aq", "--no-trunc", "--filter", "id="+cid).strip():
                break
            time.sleep(0.5)
        else:
            raise RuntimeError("cleanup")


def mount(path, dest, mode="ro"):
    return ["-v", f"{path}:{dest}:{mode}"]


def node_flags(root, build=False):
    mode = "rw" if build else "ro"
    return ["--user", f"{os.getuid()}:{os.getgid()}", "-w", "/app",
            *mount(root/"app", "/app", mode), *mount(root/"libs", "/usr/lib/x86_64-linux-gnu"),
            *mount("/usr/bin/openssl", "/usr/bin/openssl"),
            "-e", "HOME=/tmp", "-e", "NEXT_TELEMETRY_DISABLED=1", "-e", "PRISMA_HIDE_UPDATE_MESSAGE=1",
            "-e", "PRISMA_SCHEMA_ENGINE_BINARY="+ENGINE+"schema-engine-debian-openssl-3.0.x",
            "-e", "PRISMA_QUERY_ENGINE_LIBRARY="+ENGINE+"libquery_engine-debian-openssl-3.0.x.so.node",
            "-e", "AI_PROVIDER=mock", "-e", "BILLING_SCHEDULER=off", "-e", "TELEGRAM_MOCK=1"]


def runtime(root):
    # Use the agent's Debian Chromium without mounting the host home, profiles or /usr.
    libs = root/"libs"
    libs.mkdir()
    binaries = ["/usr/lib/chromium/chromium", "/usr/lib/chromium/chrome_crashpad_handler",
                "/usr/bin/openssl", "/bin/sh", "/bin/cat", "/usr/bin/env", "/usr/bin/uname",
                "/usr/bin/ls", shutil.which("node")]
    files = {"/usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2", "/usr/lib/x86_64-linux-gnu/librt.so.1"}
    for binary in binaries:
        files.update(re.findall(r"=> (/\S+)", command("ldd", binary).decode()))
    for path in files:
        require(Path(path).resolve().is_relative_to("/usr/lib"))
        shutil.copy(path, libs/Path(path).name)
    for image in (PG, NODE):
        try:
            docker("image", "inspect", image)
        except sp.CalledProcessError:
            docker("pull", image, timeout=360)


def prepare(root, sha, scenario):
    global PHASE
    PHASE = "runtime"
    runtime(root)
    app = root/"app"
    tools = root/"tools"
    app.mkdir()
    tools.mkdir()
    PHASE = "snapshot"
    archive = root/"source.tar"
    with archive.open("wb") as file:
        command("git", "--no-replace-objects", "archive", sha, output=file)
    with tarfile.open(archive) as tar:
        for entry in tar:
            require(entry.isfile() or entry.isdir())
            name = Path(entry.name).name
            require(name != ".npmrc" and (not name.startswith(".env") or name == ".env.example"))
        tar.extractall(app, filter="data")
    for name in ("package.json", "package-lock.json"):
        shutil.copy(HERE/name, tools/name)
    shutil.copy(HERE/"worker.cjs", tools)
    scenario = scenario or HERE/"example.cjs"
    require(scenario.is_file() and scenario.suffix == ".cjs" and scenario.stat().st_size <= 262144)
    shutil.copyfile(scenario, tools/"scenario.cjs")
    PHASE = "dependencies"
    # Network only for pinned dependencies, before there is a DB, account or browser.
    env = {k: v for k, v in os.environ.items() if k.upper() in PROXY or k in
           ("PATH", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE")}
    env.update(HOME=str(root), npm_config_cache=str(root/"npm-cache"), npm_config_userconfig="/dev/null")
    for package in (tools, app):
        records = json.loads((package/"package-lock.json").read_text())["packages"]
        for key, item in records.items():
            if key and not (item.get("inBundle") and not item.get("resolved")):
                require(item.get("resolved", "").startswith("https://registry.npmjs.org/"))
                require(item.get("integrity", "").startswith("sha512-"))
        command("npm", "ci", "--ignore-scripts", "--no-fund", "--no-audit", cwd=package, env=env, timeout=480)
    # Only the locked Prisma installer, never application lifecycle scripts.
    engine = records["node_modules/@prisma/engines"]
    require(engine["version"] == "6.19.3" and engine["integrity"] ==
            "sha512-RSYxtlYFl5pJ8ZePgMv0lZ9IzVCOdTPOegrs2qcbAEFrBI1G33h6wyC9kjQvo0DnYEhEVY0X4LsuFHXLKQk88g==")
    command("node", "node_modules/@prisma/engines/scripts/postinstall.js", cwd=app, env=env)
    for engine in ("libquery_engine-debian-openssl-3.0.x.so.node", "schema-engine-debian-openssl-3.0.x"):
        require((app/"node_modules/@prisma/engines"/engine).is_file())
    PHASE = "offline-build"
    report("offline build")
    with container("none", *node_flags(root, True), "--memory=5g",
                   "-e", "DATABASE_URL=postgresql://postgres@127.0.0.1:5432/agent_test",
                   NODE, "sh", "-ec", "node node_modules/prisma/build/index.js generate && "
                   "node node_modules/next/dist/bin/next build") as build:
        docker("start", "-a", build, timeout=1500, output=sp.DEVNULL)
        require((app/".next/BUILD_ID").is_file())


class Lab:
    def __init__(self, process, slot):
        self.process, self.slot = process, slot
        self.limit = time.monotonic() + 600

    def send(self, value):
        self.process.stdin.write(value + b"\n")
        self.process.stdin.flush()

    def expect(self, event):
        with selectors.DefaultSelector() as selector:
            selector.register(self.process.stdout, selectors.EVENT_READ)
            require(selector.select(max(0, self.limit - time.monotonic())))
            line = self.process.stdout.readline(256).decode().strip()
        if line.startswith("FAIL ") and line[5:] in ("isolation", "migrate", "seed", "server", "browser",
                "login", "files", "scenario", "expiry", "revoke", "preserve", "cleanup"):
            report(self.slot+" failed at "+line[5:])
        elif re.fullmatch(r"FAIL scenario:[0-9]{1,4}", line):
            report(self.slot+" failed at "+line[5:])
        require(line == event)
        report(self.slot+" "+event)

    def finish(self):
        self.send(b"finish")
        self.expect("PASS revoked expired attachments preserved external=0")
        require(self.process.wait(timeout=25) == 0)


@contextlib.contextmanager
def start(root, sha, slot):
    flags = ("--user", "postgres", "--tmpfs", "/var/lib/postgresql/data:rw,mode=0700,uid=70,gid=70",
             "--tmpfs", "/var/run/postgresql:rw,mode=0700,uid=70,gid=70",
             "-e", "PGDATA=/var/lib/postgresql/data/pgdata", "-e", "POSTGRES_DB=agent_test",
             "-e", "POSTGRES_PASSWORD_FILE=/tmp/dbkey", "--memory=512m", PG, "sh", "-ec",
             "umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \\n' >/tmp/dbkey; "
             "exec timeout -k 15 720 docker-entrypoint.sh postgres -c listen_addresses=127.0.0.1")
    with container("none", *flags) as db:
        docker("start", db)
        for _ in range(60):
            try:
                docker("exec", db, "pg_isready", "-h", "127.0.0.1", "-U", "postgres")
                break
            except sp.CalledProcessError:
                time.sleep(1)
        else:
            raise RuntimeError("db")
        info = inspect(db)
        check_policy(info, "none")
        require(info["State"]["Running"] and not info["NetworkSettings"]["Ports"])
        if slot == "A":
            info["HostConfig"]["NetworkMode"] = "bridge"
            try:
                check_policy(info, "none")
            except RuntimeError:
                report("PASS simulated unsafe network rejected")
            else:
                raise RuntimeError("guard")
        paths = ("/usr/lib/chromium", "/usr/share/fonts/truetype/dejavu", "/etc/fonts")
        options = [opt for folder in paths for opt in mount(folder, folder)]
        with container("container:"+db, "-i", *node_flags(root), *options, *mount(root/"tools", "/lab"),
                       "--memory=2280m", "--shm-size=128m", "-e", "APP_VERSION="+sha, "-e", "LAB_SLOT="+slot,
                       "-e", "APP_URL=http://127.0.0.1:3100", "-e", "UPLOAD_DIR=/tmp/uploads",
                       NODE, "node", "/lab/worker.cjs") as app:
            proc = sp.Popen(["docker", "start", "-ai", app], stdin=sp.PIPE, stdout=sp.PIPE,
                            stderr=sp.DEVNULL, bufsize=0)
            try:
                lab = Lab(proc, slot)
                secret = docker("exec", db, "cat", "/tmp/dbkey").strip()
                require(re.fullmatch(b"[0-9a-f]{64}", secret))
                lab.send(secret)
                lab.net = info["NetworkSettings"]["SandboxKey"]
                require(lab.net)
                yield lab
            finally:
                proc.stdin.close()
                proc.stdout.close()
                if proc.poll() is None:
                    proc.terminate()
                    proc.wait(timeout=10)
    report(slot+" removed")


def main():
    global PHASE
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["verify", "run"])
    parser.add_argument("--sha", required=True, help="full locally fetched trusted commit")
    parser.add_argument("--scenario", type=Path, help="trusted Playwright callback for run")
    args = parser.parse_args()
    require(args.action == "run" or not args.scenario)
    require(re.fullmatch("[0-9a-f]{40}", args.sha))
    require(command("git", "--no-replace-objects", "cat-file", "-t", args.sha).strip() == b"commit")
    require(os.getuid() != 0 and not os.getenv("DOCKER_HOST") and not os.getenv("DOCKER_CONTEXT"))
    require(docker("context", "show").strip() == b"default")
    require(docker("context", "inspect", "default", "--format", "{{.Endpoints.docker.Host}}").strip().startswith(b"unix:///"))
    require(docker("info", "--format", "{{.OSType}}/{{.Architecture}}").strip() == b"linux/x86_64")
    report(args.action+" "+args.sha)
    with tempfile.TemporaryDirectory(prefix="vibeon-lab-") as path:
        root = Path(path)
        prepare(root, args.sha, args.scenario)
        PHASE = "isolated-run"
        if args.action == "verify":
            with start(root, args.sha, "B") as b:
                with start(root, args.sha, "A") as a:
                    require(a.net != b.net)
                    report("PASS different network namespaces")
                    a.expect("READY")
                    b.expect("READY")
                    a.finish()
                with start(root, args.sha, "reset") as reset:
                    require(reset.net not in (a.net, b.net))
                    reset.expect("READY")
                    reset.finish()
                b.finish()
        else:
            with start(root, args.sha, "run") as lab:
                lab.expect("READY")
                lab.finish()
    report("PASS "+args.action+" "+args.sha)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    try:
        main()
    except (Exception, KeyboardInterrupt):
        report("FAIL "+PHASE+" (details suppressed)")
        sys.exit(1)
