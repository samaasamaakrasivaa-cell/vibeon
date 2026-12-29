"""Manual, single-key operation. Run on main only, under the normal release lock."""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import signal
import sys
import tempfile
import time
import urllib.request

KEY = "EGE_LINKED_SOURCE"
# No lesson or user data leave PostgreSQL. Include early starts and overruns.
IDLE = """
SELECT NOT EXISTS (
 SELECT FROM "LessonInstance" WHERE status <> 'CANCELLED'
 AND "startsAt" <= timezone('UTC',now()) + interval '10 minutes'
 AND "startsAt" + greatest("durationMin",60) * interval '1 minute'
     >= timezone('UTC',now()) - interval '30 minutes'
) AND NOT EXISTS (
 SELECT FROM "User" WHERE "lastSeenAt" >= timezone('UTC',now()) - interval '10 minutes'
) AND NOT EXISTS (
 SELECT FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
 AND backend_type='client backend' AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL)
);
"""
# Check both network stacks inside the app namespace, including SSE and keepalive.
SOCKETS = r"""
const fs=require('fs');
let listening=false;
for(const name of ['tcp','tcp6']){
 const lines=fs.readFileSync('/proc/net/'+name,'utf8').trim().split('\n').slice(1);

 for(const line of lines){
  const [,address,,state,queue]=line.trim().split(/\s+/);
  if(!address || !state) throw Error();
  if(!address.endsWith(':0BB8')) continue;
  if(state==='0A' && queue.split(':')[1]==='00000000') listening=true;
  else if(state!=='06') process.exit(2);
 }
}
if(!listening) process.exit(3);
console.log('idle')
"""


def require(ok):
    if not ok:
        raise ValueError()


def window(start):
    require(re.fullmatch('[0-9]{10}', start) and 0 <= time.time() - int(start) <= 45)


def edit(raw, value):
    require(value in ('0', '1') and '\r' not in raw)
    lines = [line for line in raw.splitlines() if KEY in line and not line.lstrip().startswith('#')]
    entry = KEY + '=' + value
    if not lines:
        return raw + ('' if raw.endswith('\n') else '\n') + entry + '\n'
    require(len(lines) == 1 and re.fullmatch(KEY + '=[01]', lines[0]))
    return re.sub('^' + KEY + '=[01]$', entry, raw, flags=re.M)


def quiet(r, command):
    args = ['docker', 'exec', r.db_id, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
            '-U', 'vibeon', '-d', 'vibeon', '-c', IDLE]
    require(command(args, reason='db', timeout=4).strip() == b't')
    require(command(['docker', 'exec', r.app_id, 'node', '-e', SOCKETS],
                    reason='http', timeout=4).strip() == b'idle')


def health(sha):
    opener = urllib.request.build_opener(NoRedirect)
    with opener.open('https://vibeon.online/api/health', timeout=3) as response:
        data = json.loads(response.read(4096))
        require(response.status == 200 and data.get('version') == sha
                and data.get('ok') is True and data.get('db') == 'up')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def environment(rows):
    require(isinstance(rows, list))
    result = {}
    for row in rows:
        name, sep, value = row.partition('=')
        require(name and sep and name not in result)
        result[name] = value
    return result


def policy(env, sha):
    require(env.get('APP_VERSION') == sha and env.get(KEY, '0') in ('0', '1'))
    # No Strict implementation in the approved base. Fail closed on aliases.
    for name, value in env.items():
        if 'STRICT' in name.upper() or re.search(r'W(?:RITING)?_?37|EGE_?37', name.upper()):
            require(value == '0')


def fingerprint(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).digest()


def desired(r, command):
    # Command captures stdout/stderr locally. Never log config, values or hashes.
    cfg = json.loads(command(r.compose('config', '--format', 'json'), reason='compose', timeout=5))
    app = cfg['services']['app']
    require(app['image'] == r.image)
    base = environment(json.loads(command(['docker', 'image', 'inspect', '-f', '{{json .Config.Env}}',
                                          r.image], reason='defaults', timeout=4)))
    overrides = app['environment']
    require(all(isinstance(v, str) for v in overrides.values()))
    effective = {**base, **overrides}
    policy(effective, r.sha)
    # Compare all services, including interpolations outside the app.
    overrides.pop(KEY, None)
    return fingerprint(cfg), effective


def running(r, command, expected):
    app = command(r.compose('ps', '-q', 'app'), reason='app', timeout=5).decode().strip()
    require(re.fullmatch('[a-f0-9]{64}', app))
    image, active, rows = json.loads(command(['docker', 'inspect', '-f',
        '[{{json .Image}},{{json .State.Running}},{{json .Config.Env}}]', app], reason='runtime', timeout=5))
    require(active is True and image == r.image and environment(rows) == expected)
    policy(expected, r.sha)
    return app


def snapshot(r, raw):
    expected = {**r.config_before, '.env': hashlib.sha256(raw.encode()).hexdigest()}
    paths = (r.root / '.env', r.root / 'docker-compose.prod.yml', r.override, r.journal)
    require(all(p.is_file() and not p.is_symlink() for p in paths))
    require(r.config_fingerprint() == expected and not os.path.lexists(r.root / '.env.new'))
    return (r.override.read_bytes(), r.journal.read_bytes())


def restart(r, command, target, raw, files):
    command(r.compose('up', '-d', '--no-deps', '--no-build', '--pull', 'never',
                      '--force-recreate', '--timeout', '10', 'app'), reason='switch', timeout=25)
    app = running(r, command, target[1])
    for _ in range(10):
        try:
            health(r.sha)
            time.sleep(1)
            health(r.sha)
            break
        except Exception:
            time.sleep(1)
    else:
        raise ValueError()
    require(snapshot(r, raw) == files and desired(r, command) == target)
    require(running(r, command, target[1]) == app)


def toggle(r, api, start, value):
    command = api['command']
    path = r.root / '.env'
    require(not path.is_symlink() and path.is_file())
    before = path.read_bytes().decode()
    after = edit(before, value)
    files = snapshot(r, before)
    original = desired(r, command)
    previous = original[1]
    require(running(r, command, previous) == r.app_id)
    require((KEY not in previous and not re.search('^'+KEY+'=', before, re.M))
            or (KEY in previous and re.search('^'+KEY+'='+previous[KEY]+'$', before, re.M)))
    if previous.get(KEY, '0') == value:
        health(r.sha)
        health(r.sha)
        return 'unchanged'
    require(before != after)
    target = original[0], {**previous, KEY: value}
    try:
        time.sleep(7)
        quiet(r, command)
        time.sleep(5)
        quiet(r, command)
        window(start)
    except Exception:
        return 'busy_or_unknown'
    require(snapshot(r, before) == files and desired(r, command) == original)
    require(running(r, command, previous) == r.app_id)
    switched = False
    try:
        api['atomic_write'](path, after)
        require(snapshot(r, after) == files and desired(r, command) == target)
        require(running(r, command, previous) == r.app_id)
        quiet(r, command)
        require(snapshot(r, after) == files)
        window(start)
        signal.alarm(55)
        switched = True
        restart(r, command, target, after, files)
        signal.alarm(0)
        return 'verified'
    except BaseException:
        signal.alarm(0)
        with api['recovery_signals']():
            signal.alarm(60)
            try:
                # Never overwrite a concurrent edit or restart a different image.
                if path.read_bytes() != before.encode():
                    require(not path.is_symlink() and path.read_bytes() == after.encode())
                    api['atomic_write'](path, before)
                require(snapshot(r, before) == files and desired(r, command) == original)
                if switched:
                    restart(r, command, original, before, files)
                    return 'rolled_back'
                require(running(r, command, previous) == r.app_id)
                return 'blocked'
            finally:
                signal.alarm(0)



class Deadline(BaseException):
    pass


def interrupt(*_):
    raise Deadline()


def server(stage, sha, image, compose, proxy, start, value):
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGINT, interrupt)
    signal.signal(signal.SIGALRM, interrupt)
    sys.path.insert(0, stage)
    api = runpy.run_path(stage + '/release-apply.py')
    with api['release_lock'](api['ROOT']):
        window(start)
        r = api['Release'](sha, image, sha, image, compose, image, allowed_proxy_image=proxy)
        r.verified_running_release()
        return toggle(r, api, start, value)


def dispatch():
    require(os.getenv('IDLE_WINDOW') == 'true')
    require(os.getenv('GITHUB_REPOSITORY') == 'samaasamaakrasivaa-cell/vibeon'
            and os.getenv('GITHUB_REF') == 'refs/heads/main'
            and os.getenv('GITHUB_EVENT_NAME') == 'workflow_dispatch'
            and os.getenv('GITHUB_RUN_ATTEMPT') == '1')
    sha, target, start, value = [os.environ[k] for k in ('DEPLOYED','GITHUB_SHA','START','VALUE')]
    window(start)
    require(re.fullmatch('[0-9a-f]{40}', sha) and value in ('0','1'))
    d = runpy.run_path('scripts/run-delivery.py')
    d['assert_current_main'](target)
    policy = d['validate_policy'](json.loads(d['committed_file'](target, 'deploy/release-policy.json')))
    require(policy['enabled'])
    proxy = policy['shared_proxy_image']
    with tempfile.TemporaryDirectory() as tmp:
        conn = d['Connection'](Path(tmp) / 'ssh')
        state = conn.preflight(proxy, target)
        require(state.revision == state.health_version == sha)
        try:
            conn.stage(target)
            d['assert_current_main'](target)
            args = ['python3', '-', conn.remote_directory, sha, state.image,
                    policy['compose_sha256'], proxy, start, value]
            result = conn.run(shlex.join(args), 'unknown', data=d['committed_file'](
                target, 'scripts/linked-source.py'), timeout=220).decode().strip()
            require(result in ('busy_or_unknown','verified','unchanged','rolled_back','blocked'))
            print(result, sha, state.image)
            return result in ('verified','unchanged')
        finally:
            conn.cleanup(target)


if __name__ == '__main__':
    try:
        if sys.argv[0] == '-':
            print(server(*sys.argv[1:]))
        else:
            sys.exit(0 if dispatch() else 1)
    except (Exception, Deadline):
        sys.exit('Blocked or unknown. Verify release and health before any retry.')
