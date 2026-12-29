"""Manual, single-key operation. Run on main only, under the normal release lock."""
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
    require(re.fullmatch('[0-9]{10}', start) and 0 <= time.time() - int(start) <= 60)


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


def restart(r, command, expected):
    command(r.compose('up', '-d', '--no-deps', '--no-build', '--pull', 'never',
                      '--force-recreate', '--timeout', '10', 'app'), reason='switch', timeout=25)
    app = command(r.compose('ps', '-q', 'app'), reason='app', timeout=5).decode().strip()
    require(re.fullmatch('[a-f0-9]{64}', app))
    require(command(['docker', 'inspect', '-f', '{{.Image}}', app],
                    reason='image', timeout=5).decode().strip() == r.image)
    require(runtime(app, command) == expected)
    for _ in range(10):
        try:
            health(r.sha)
            time.sleep(1)
            health(r.sha)
            return
        except Exception:
            time.sleep(1)
    raise ValueError()


def runtime(app, command):
    check = """console.log(JSON.stringify({APP_VERSION:process.env.APP_VERSION,
              EGE_LINKED_SOURCE:process.env.EGE_LINKED_SOURCE}))"""
    return json.loads(command(['docker', 'exec', app, 'node', '-e', check],
                              reason='environment', timeout=5))


def toggle(r, api, start, value):
    command = api['command']
    path = r.root / '.env'
    require(not path.is_symlink() and path.is_file() and not os.path.lexists(r.root / '.env.new'))
    before = path.read_bytes().decode()
    after = edit(before, value)
    previous = runtime(r.app_id, command)
    require(previous.get('APP_VERSION') == r.sha and previous.get(KEY, '0') in ('0', '1'))
    require((KEY not in previous and not re.search('^'+KEY+'=', before, re.M))
            or (KEY in previous and re.search('^'+KEY+'='+previous[KEY]+'$', before, re.M)))
    if previous.get(KEY, '0') == value:
        health(r.sha)
        return 'unchanged'
    require(before != after)
    try:
        time.sleep(7)  # let preflight health keepalives drain
        quiet(r, command)
        time.sleep(5)
        quiet(r, command)
        window(start)
    except Exception:
        return 'busy_or_unknown'
    require(r.config_fingerprint() == r.config_before)
    switched = False
    try:
        api['atomic_write'](path, after)
        expected = {**previous, KEY: value}
        require(path.read_bytes() == after.encode())
        quiet(r, command)
        window(start)
        switched = True
        signal.alarm(55)
        restart(r, command, expected)
        signal.alarm(0)
        return 'verified'
    except BaseException:
        signal.alarm(0)
        api['atomic_write'](path, before)
        if switched:
            signal.alarm(60)
            restart(r, command, previous)
            signal.alarm(0)
            return 'rolled_back'
        return 'blocked'


class Deadline(BaseException):
    pass


def interrupt(*_):
    raise Deadline()


def server(stage, sha, image, compose, proxy, start, value):
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGALRM, interrupt)
    sys.path.insert(0, stage)
    api = runpy.run_path(stage + '/release-apply.py')
    with api['release_lock'](api['ROOT']):
        window(start)
        r = api['Release'](sha, image, sha, image, compose, image, allowed_proxy_image=proxy)
        r.verified_running_release()
        return toggle(r, api, start, value)


def dispatch():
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
