"""One same-job Docker image, no registry or remote server client."""
import argparse
from contextlib import contextmanager
import json
import os
import re
import secrets
import signal
import subprocess as sp
import sys
import tempfile
import time

from run import HERE, PG, Lab, command, container, docker, inspect, report, require

REPO = "samaasamaakrasivaa-cell/vibeon"
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")
MODES = {"demo": "demo-pair.cjs", "finance": "finance.cjs", "pair": "example.cjs"}
LABEL = "io.vibeon.lab"
COMMON = ["-e", "HOME=/tmp", "-e", "APP_URL=http://127.0.0.1:3100",
          "-e", "AI_PROVIDER=mock", "-e", "TELEGRAM_MOCK=1", "-e", "BILLING_SCHEDULER=off",
          "-e", "UPLOAD_DIR=/tmp/uploads", "-e", "NEXT_TELEMETRY_DISABLED=1"]


def authorize(env, receipt):
    require(env.get("GITHUB_REPOSITORY") == REPO and env.get("RUNNER_ENVIRONMENT") == "github-hosted")
    require(env.get("GITHUB_ACTIONS") == "true")
    require(not any(env.get(k) for k in ("SSH_KEY", "SSH_HOST", "DATABASE_URL", "DOCKER_HOST", "DOCKER_CONTEXT")))
    sha = env["GITHUB_SHA"]
    require(re.fullmatch("[a-f0-9]{40}", sha))
    run = env["GITHUB_RUN_ID"] + "." + env["GITHUB_RUN_ATTEMPT"]
    require(re.fullmatch(r"[1-9]\d*\.[1-9]\d*", run))
    if receipt is None:
        require(env["GITHUB_EVENT_NAME"] == "pull_request" and
                re.fullmatch(r"refs/pull/\d+/merge", env["GITHUB_REF"]))
        return sha, run, None
    require(env["GITHUB_EVENT_NAME"] == "push" and env["GITHUB_REF"] == "refs/heads/main")
    require(env["GITHUB_WORKFLOW"] == "CI" and env["GITHUB_JOB"] == "docker")
    require(receipt["run"] == run and receipt["status"] == "released" and receipt["sha"] == sha)
    require(DIGEST.fullmatch(receipt["image"]))
    return sha, run, receipt["image"]


def exact(meta, sha, expected):
    image = meta["Id"]
    require(DIGEST.fullmatch(image) and (expected is None or image == expected))
    cfg = meta["Config"]
    require(cfg["User"] == "app" and not cfg.get("Volumes"))
    require(all(cfg["Labels"][k] == sha for k in
                ("org.opencontainers.image.revision", "io.vibeon.recipe-revision")))
    require([v for v in cfg["Env"] if v.startswith("APP_VERSION=")] == ["APP_VERSION="+sha])
    return image


def owned(info, cid, label, image=None):
    require(info["Id"] == cid and info["Config"]["Labels"][LABEL] == label)
    require(all(m["Type"] == "tmpfs" for m in info["Mounts"]))
    if image:
        require(info["Image"] == image)


@contextmanager
def unit(label, network, *args, image=None):
    try:
        with container(network, "--label", LABEL+"="+label, *args) as cid:
            owned(inspect(cid), cid, label, image)
            yield cid
    finally:
        require(not docker("ps", "-aq", "--filter", "label="+LABEL+"="+label).strip())
        report("removed "+label)


def sql(db, query):
    sp.run(["docker", "exec", "-i", db, "psql", "-X", "-U", "postgres", "-d", "agent_test",
            "-v", "ON_ERROR_STOP=1"], input=query.encode(), check=True,
           stdout=sp.DEVNULL, stderr=sp.DEVNULL, timeout=20)


@contextmanager
def attached(cid, key, driver=False):
    proc = sp.Popen(["docker", "start", "-ai", cid], stdin=sp.PIPE, bufsize=0,
                    stdout=sp.PIPE if driver else sp.DEVNULL, stderr=sp.DEVNULL)
    try:
        lab = Lab(proc, "image")
        lab.limit = time.monotonic()+285
        lab.send(key.encode())
        yield lab
    finally:
        proc.stdin.close()
        if proc.stdout:
            proc.stdout.close()
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=15)


# No source tree, uploads, browser files, credentials or host mounts in the app.
# TTL enforced by coreutils inside the container even if the driver disappears.
APP = """read -r key
exec env -i PATH="$PATH" HOME=/tmp HOSTNAME=127.0.0.1 PORT=3000 NODE_ENV=production \
  NEXT_TELEMETRY_DISABLED=1 APP_VERSION="$APP_VERSION" APP_URL="$APP_URL" UPLOAD_DIR="$UPLOAD_DIR" \
  AI_PROVIDER=mock BILLING_SCHEDULER=off TELEGRAM_MOCK=1 \
  DATABASE_URL="postgresql://lab_app:$key@127.0.0.1:5432/agent_test" node server.js"""


def scenario(run, image, driver, sha, mode):
    token = run+"."+secrets.token_hex(12)
    report("workspace "+token+" "+mode)
    with unit(token+".pg", "none", "--user", "postgres", "--memory=768m",
              "--tmpfs", "/var/lib/postgresql/data:rw,mode=0700,uid=70,gid=70",
              "--tmpfs", "/var/run/postgresql:rw,mode=0700,uid=70,gid=70",
              "-e", "PGDATA=/var/lib/postgresql/data/pgdata", "-e", "POSTGRES_DB=agent_test",
              "-e", "POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256", "-e", "POSTGRES_PASSWORD_FILE=/tmp/dbkey",
              PG, "sh", "-ec", "umask 077; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \\n' >/tmp/dbkey; "
              "exec timeout -k 10 420 docker-entrypoint.sh postgres -c listen_addresses=127.0.0.1") as db:
        docker("start", db)
        for _ in range(60):
            try:
                docker("exec", db, "pg_isready", "-h", "127.0.0.1", "-U", "postgres")
                break
            except sp.CalledProcessError:
                time.sleep(1)
        else:
            raise RuntimeError("postgres")
        fixture, app = secrets.token_hex(32), secrets.token_hex(32)
        sql(db, f"""CREATE ROLE fixture LOGIN PASSWORD '{fixture}';
            CREATE ROLE lab_app LOGIN PASSWORD '{app}';
            REVOKE CONNECT ON DATABASE postgres, template1 FROM PUBLIC;
            REVOKE ALL ON DATABASE agent_test FROM PUBLIC;
            GRANT CONNECT, CREATE ON DATABASE agent_test TO fixture;
            GRANT CONNECT ON DATABASE agent_test TO lab_app;
            REVOKE CREATE ON SCHEMA public FROM PUBLIC;
            GRANT CREATE ON SCHEMA public TO fixture;""")
        net = "container:"+db
        with unit(token+".driver", net, "-i", *COMMON, "--memory=2304m", "--shm-size=128m",
                  "-e", "LAB_SLOT=run", "-e", "LAB_IMAGE=1", "-e", "APP_VERSION="+sha,
                  "-e", "PRISMA_HIDE_UPDATE_MESSAGE=1", "--entrypoint", "timeout", driver,
                  "-k", "10", "330", "node", "/lab/worker.cjs", image=driver) as worker, attached(worker, fixture, True) as lab:
            lab.expect("SEEDED")
            sql(db, """GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO lab_app;
                REVOKE ALL ON TABLE public._prisma_migrations FROM lab_app;
                GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO lab_app;""")
            with unit(token+".app", net, "-i", *COMMON, "--memory=1536m", "--entrypoint", "timeout",
                      image, "-k", "10", "300", "sh", "-ec", APP, image=image) as server, attached(server, app):
                lab.send(b"app")
                lab.expect("READY")
                lab.finish()
                require(inspect(server)["State"]["Running"])
    report("clean "+token)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=MODES)
    parser.add_argument("--released", action="store_true", help="same-job delivery receipt on stdin")
    args = parser.parse_args()
    receipt = json.loads(sys.stdin.buffer.read(65536)) if args.released else None
    require(not args.released or isinstance(receipt, dict))
    sha, run, expected = authorize(os.environ, receipt)
    require(command("git", "rev-parse", "HEAD").decode().strip() == sha)
    require(not command("git", "status", "--porcelain", "--untracked-files=no"))
    require(os.getuid() != 0 and docker("context", "show").strip() == b"default")
    require(docker("context", "inspect", "default", "--format", "{{.Endpoints.docker.Host}}").strip()
            == b"unix:///var/run/docker.sock")
    image = exact(json.loads(docker("image", "inspect", "vibeon-release:"+sha))[0], sha, expected)
    report(("released " if expected else "candidate ")+sha+" "+image)
    # Only setup can reach package repositories. No database exists at this point.
    docker("pull", PG, timeout=300)
    with tempfile.TemporaryDirectory() as tmp:
        iid = os.path.join(tmp, "iid")
        docker("build", "--iidfile", iid, "-f", str(HERE/"browser.Dockerfile"),
               "--build-arg", "SCENARIO="+MODES[args.mode], ".", timeout=650, output=sp.DEVNULL)
        with open(iid) as file:
            driver = file.read().strip()
        require(DIGEST.fullmatch(driver))
        scenario(run, image, driver, sha, args.mode)
    report("PASS "+args.mode+" "+("released" if expected else "candidate")+" "+sha+" "+image)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    try:
        main()
    except (Exception, KeyboardInterrupt):
        report("FAIL image lab (details suppressed)")
        sys.exit(1)
