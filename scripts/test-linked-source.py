from contextlib import nullcontext
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, main, mock, skipUnless
import tempfile
import json
import os
import runpy
import uuid
import time

spec = importlib.util.spec_from_file_location('linked', Path(__file__).with_name('linked-source.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Linked(TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.r = SimpleNamespace(root=Path(tmp.name), app_id='app', db_id='db', sha='a'*40,
                                 config_before=1, config_fingerprint=lambda: 1)
        self.env = self.r.root / '.env'
        self.old = 'OTHER=2\n# comment\n'
        self.env.write_text(self.old)
        self.now = str(int(time.time()))
        self.command = mock.Mock(side_effect=[b't', b'idle']*3)
        self.api = dict(command=self.command, atomic_write=Path.write_text, recovery_signals=nullcontext)
        for target in [mock.patch.object(m.time, 'sleep'), mock.patch.object(m.signal, 'alarm'),
                       mock.patch.object(m, 'desired', side_effect=lambda r, cmd: (1, {'APP_VERSION': r.sha,
                          **({m.KEY:'1'} if 'EGE_LINKED_SOURCE=1' in self.env.read_text() else {})})),
                       mock.patch.object(m, 'snapshot', return_value=1),
                       mock.patch.object(m, 'running', return_value='app'),
                       mock.patch.object(m, 'health'), mock.patch.object(m, 'restart')]:
            target.start()
            self.addCleanup(target.stop)

    def run_toggle(self):
        return m.toggle(self.r, self.api, self.now, '1')

    def test_single_key(self):
        self.assertEqual(self.run_toggle(), 'verified')
        self.assertEqual(self.env.read_text(), self.old + m.KEY + '=1\n')
        self.assertEqual(m.edit(self.env.read_text(), '0'), self.old + m.KEY + '=0\n')
        self.assertEqual(self.command.call_count, 6)
        m.restart.assert_called_once()

    def test_invalid(self):
        for value in ('', '01', 'true', '1\nOTHER=3'):
            with self.assertRaises(ValueError):
                m.edit(self.old, value)
        for raw in ('export '+m.KEY+'=0', (m.KEY+'=1\n')*2):
            with self.assertRaises(ValueError):
                m.edit(raw, '0')

    def test_active_or_unknown(self):
        for seq in ([b'f'], [b't', b'busy'], [b't', b'idle', OSError()]):
            self.command.side_effect = seq
            self.assertEqual(self.run_toggle(), 'busy_or_unknown')
        m.restart.assert_not_called()
        self.assertEqual(self.env.read_text(), self.old)

    def test_race(self):
        self.command.side_effect = [b't', b'idle']*2 + [b'f']
        self.assertEqual(self.run_toggle(), 'blocked')
        self.assertEqual(self.env.read_text(), self.old)
        m.restart.assert_not_called()

    def test_rollback(self):
        m.restart.side_effect = [m.Deadline(), None]
        self.assertEqual(self.run_toggle(), 'rolled_back')
        self.assertEqual(self.env.read_text(), self.old)
        self.assertEqual(m.restart.call_args.args[2][1], {'APP_VERSION':self.r.sha})

    def test_concurrent_edit(self):
        def conflict(*_):
            self.env.write_text('OTHER=3')
            raise ValueError()
        m.restart.side_effect = conflict
        with self.assertRaises(ValueError):
            self.run_toggle()
        self.assertEqual(self.env.read_text(), 'OTHER=3')
        m.restart.assert_called_once()

    def test_other_service_drift(self):
        base = (1, {'APP_VERSION':self.r.sha})
        m.desired.side_effect = [base, base, (2, {**base[1], m.KEY:'1'}), base]
        self.assertEqual(self.run_toggle(), 'blocked')
        self.assertEqual(self.env.read_text(), self.old)
        m.restart.assert_not_called()

    def test_unverified_rollback(self):
        m.restart.side_effect = [ValueError(), m.Deadline()]
        with self.assertRaises(m.Deadline):
            self.run_toggle()
        self.assertEqual(self.env.read_text(), self.old)

    def test_drift(self):
        m.running.return_value = 'other'
        with self.assertRaises(ValueError):
            self.run_toggle()
        m.restart.assert_not_called()

    def test_window(self):
        for offset in (-46, 5):
            with self.assertRaises(ValueError):
                m.window(str(int(self.now)+offset))

    def test_same(self):
        self.assertEqual(m.toggle(self.r, self.api, self.now, '0'), 'unchanged')
        m.restart.assert_not_called()


class Configuration(TestCase):
    def test_off_only(self):
        for key in ('EGE_WRITING_37', 'EGE_W37', 'W37', 'EGE_STRICT', 'AI_STRICT_MODE'):
            for value in ('1', 'true', '', 'unknown'):
                with self.assertRaises(ValueError):
                    m.policy({'APP_VERSION':'x', key:value}, 'x')
            m.policy({'APP_VERSION':'x', key:'0'}, 'x')
        with self.assertRaises(ValueError):
            m.environment(['OTHER=test', 'OTHER=test'])

    def test_runtime(self):
        r = SimpleNamespace(sha='x', image='pinned', compose=lambda *a:list(a))
        for extra in ('EGE_WRITING_37=1', 'STRICT=1', 'OTHER=changed', 'EGE_LINKED_SOURCE=0'):
            cmd = mock.Mock(side_effect=[b'a'*64, json.dumps(['pinned', True, ['APP_VERSION=x', extra]])])
            with self.assertRaises(ValueError):
                m.running(r, cmd, {'APP_VERSION':'x'})

    def test_missing_attestation(self):
        with mock.patch.dict(os.environ, {}, clear=True), self.assertRaises(ValueError):
            m.dispatch()


@skipUnless(os.getenv('LINKED_LOCAL_DOCKER') == '1', 'explicit local Docker only')
class LocalCompose(TestCase):
    def test_recreate(self):
        api = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'deploy/release-apply.py'))
        command = api['command']
        def local(*args):
            return command(['docker', *args], reason='test').decode().strip()
        self.assertFalse(os.getenv('DOCKER_HOST') or os.getenv('DOCKER_CONTEXT'))
        self.assertEqual(local('context','show'), 'default')
        self.assertTrue(local('context','inspect','default','-f','{{.Endpoints.docker.Host}}').startswith('unix:///'))
        image = local('image','inspect','-f','{{.Id}}','postgres:16-alpine')
        project = 'linked-test-' + uuid.uuid4().hex
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            r = SimpleNamespace(root=root, image=image, sha='a'*40,
                                override=root/'override', journal=root/'journal')
            r.override.write_text('{}')
            r.journal.write_text('{}')
            env = root/'.env'
            # Declare test proxy variables explicitly, so Docker client defaults
            # cannot inject undeclared configuration into this disposable app.
            proxies = ('HTTP_PROXY','HTTPS_PROXY','NO_PROXY','ALL_PROXY','FTP_PROXY')
            before = ''.join(key+'=\n' for name in proxies for key in (name, name.lower()))
            before += 'OTHER=synthetic\nEGE_WRITING_37=0\nEGE_STRICT=0\n'
            env.write_text(before)
            cfg = root/'docker-compose.prod.yml'
            cfg.write_text(json.dumps({'services':{'app':{
                'image':image, 'env_file':['.env'], 'environment':{'APP_VERSION':r.sha},
                'network_mode':'none', 'entrypoint':['sleep','300'], 'read_only':True}}}))
            r.compose = lambda *args:['docker','compose','-p',project,'--env-file',str(env),'-f',str(cfg),*args]
            r.config_fingerprint = lambda: api['Release'].config_fingerprint(r)
            r.config_before = r.config_fingerprint()
            try:
                command(r.compose('up','-d','--no-build','--pull','never'),reason='test')
                r.app_id = command(r.compose('ps','-q','app'),reason='test').decode().strip()
                original = m.desired(r,command)
                self.assertEqual(m.running(r,command,original[1]), r.app_id)
                with mock.patch.object(m,'quiet'), mock.patch.object(m.time,'sleep'), mock.patch.object(m,'health') as h:
                    def flip(value):
                        return m.toggle(r,api,str(int(time.time())),value)
                    # Startup fails after the actual container switch. Restore and verify.
                    h.side_effect = [ValueError()]*10 + [None,None]
                    self.assertEqual(flip('1'), 'rolled_back')
                    self.assertEqual(env.read_text(),before)
                    r.app_id = m.running(r,command,original[1])
                    h.side_effect = None
                    self.assertEqual(flip('1'), 'verified')
                    r.app_id = m.running(r,command,{**original[1],m.KEY:'1'})
                    r.config_before = r.config_fingerprint()
                    self.assertEqual(flip('0'), 'verified')
                    m.running(r,command,{**original[1],m.KEY:'0'})
            finally:
                command(r.compose('down','-v','--timeout','2'),reason='cleanup')



class Observation(TestCase):
    def setUp(self):
        self.sha = 'a'*40
        self.image = 'sha256:'+'b'*64
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for path in ('.release.lock','.env','docker-compose.prod.yml','release-image.json'):
            (self.root/path).write_text('synthetic')
        (self.root/'release-state.json').write_text(json.dumps(
            dict(status='released',sha=self.sha,image=self.image)))
        self.files = {p.name:p.read_bytes() for p in self.root.iterdir()}
        self.sql = [b't|t|t',b't|t|t']
        self.tcp = [b'idle',b'idle']
        self.commands = []

    def check(self):
        def run(args, **kw):
            self.commands.append(args)
            if 'inspect' in args:
                self.assertEqual(args[-1],'a'*64)
                out = b'{"3000/tcp":[{"HostIp":"127.0.0.1","HostPort":"3100"}]}'
            elif 'psql' in args:
                self.assertIn('default_transaction_read_only=on',args[3])
                out = self.sql.pop(0)
            elif 'node' in args:
                out = self.tcp.pop(0)
            else:
                self.assertEqual(args[-3:], ['ps','-q','db'])
                out = b'b'*64
            return SimpleNamespace(stdout=out)
        with mock.patch('subprocess.run', side_effect=run), mock.patch.object(m.time,'sleep'), \
             mock.patch.object(m,'desired',return_value=(1,{m.KEY:'0'})), \
             mock.patch.object(m,'running',return_value='a'*64), \
             mock.patch.object(m,'toggle',side_effect=AssertionError):
            return m.observe_server(self.sha,self.image,m.hashlib.sha256(b'synthetic').hexdigest(),self.root)

    def test_read_only(self):
        self.assertEqual(self.check(),'111101X')
        self.assertEqual(self.files,{p.name:p.read_bytes() for p in self.root.iterdir()})
        self.assertEqual(len(self.commands),7)

    def test_any_busy_sample(self):
        self.sql = [b'f|t|t',b't|f|f']
        self.tcp[1] = b'busy'
        self.assertEqual(self.check(),'000001X')

    def test_unknown(self):
        self.sql[0] = b''
        with self.assertRaises(ValueError):
            self.check()

    def test_release_in_progress(self):
        import fcntl
        with (self.root/'.release.lock').open('rb') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError):
                self.check()
        self.assertFalse(self.commands)

    def test_profile(self):
        sha = '66d387eba94ea1f74d9d3d2c90b95065b9fe0e19'
        base = {'AI_PROVIDER':'yandex'}
        self.assertEqual(m.check_profile(base, sha), '0')
        for bit in ('0','1'):
            env = dict(base, AI_MODEL_CHECK='deepseek-v4.1-flash/latest',AI_JSON_MODE=bit)
            self.assertEqual(m.check_profile(env,sha), bit)
        for key in ('AI_PROVIDER','AI_MODEL_CHECK','AI_JSON_MODE'):
            self.assertEqual(m.check_profile({**base,key:'private\n::error::'},sha),'X')
        self.assertEqual(m.check_profile(base,'b'*40),'X')
        self.assertEqual(m.check_profile({},sha),'X')

    def test_preflight_peer_is_opt_in(self):
        driver = runpy.run_path(str(Path(m.__file__).with_name('run-delivery.py')))
        observe_peer = driver['Connection'].preflight
        conn = mock.Mock()
        checks = dict(app_image_id=self.image,app_revision=self.sha,health_version=self.sha,health_ok=True)
        report = dict(schema_version=1,status='observed',read_only=True,checks=checks)
        with mock.patch.dict(observe_peer.__globals__, {'committed_file':lambda *_: b'test'}):
            for count in (None,0,1,2,True,'1'):
                checks['trusted_proxy_count'] = count
                conn.run.return_value = json.dumps(report).encode()
                baseline = observe_peer(conn,self.image,self.sha)
                self.assertEqual(baseline.revision,self.sha)
                state, peer = observe_peer(conn,self.image,self.sha,with_peer=True)
                self.assertEqual(state,baseline)
                self.assertEqual(peer,type(count) is int and count == 1)

    def test_app_port(self):
        local = {'HostIp':'127.0.0.1','HostPort':'3100'}
        self.assertTrue(m.loopback_only({'3000/tcp':[local]}))
        for rows in (None, [], [local,local], [dict(local,HostIp='0.0.0.0')],
                     [dict(local,HostPort='0')], [dict(local,HostIp='::')]):
            self.assertFalse(m.loopback_only({'3000/tcp':rows}))
        self.assertFalse(m.loopback_only({'3000/tcp':[local],'80/tcp':[local]}))

    def test_observe_entry(self):
        source = Path(m.__file__).read_bytes()
        conn = mock.Mock()
        state = SimpleNamespace(revision=self.sha,health_version=self.sha,image=self.image)
        conn.preflight.return_value = state, True
        conn.run.return_value = b'1111010'
        driver = dict(Connection=lambda _:conn, assert_current_main=mock.Mock(),
                      validate_policy=lambda _:dict(enabled=True,shared_proxy_image=self.image,compose_sha256='a'*64),
                      committed_file=lambda _,p:source if p.endswith('.py') else b'{}')
        repo = 'samaasamaakrasivaa-cell/vibeon'
        with mock.patch.dict(os.environ, dict(GITHUB_REPOSITORY=repo,GITHUB_REF='refs/heads/main',
                GITHUB_EVENT_NAME='workflow_dispatch',GITHUB_RUN_ATTEMPT='1',GITHUB_SHA='b'*40,
                GITHUB_WORKFLOW_REF=repo+'/.github/workflows/linked-preflight.yml@refs/heads/main',
                DEPLOYED=self.sha,EXPECTED_IMAGE=self.image), clear=True), \
             mock.patch.object(m.runpy,'run_path',return_value=driver), mock.patch.object(m,'health'), \
             mock.patch('builtins.print') as output:
            self.assertTrue(m.observe())
            output.assert_any_call('yandex/deepseek-v4.1-flash/latest JSON=0')
            output.assert_any_call('exclusive_route_proven=false sibling_isolation_proven=false')
            conn.run.return_value = b'111101X'
            self.assertFalse(m.observe())
            output.assert_any_call('STOP')
            conn.run.return_value = b'1111001'
            self.assertFalse(m.observe())
            output.assert_any_call('yandex/deepseek-v4.1-flash/latest JSON=1')
            conn.run.return_value = b'1111011'
            conn.preflight.return_value = state, False
            self.assertFalse(m.observe())
            conn.preflight.return_value = state, True
            self.assertTrue(conn.run.call_args.args[0].startswith('python3 -B - --read-server '))
            self.assertEqual(conn.run.call_args.kwargs['data'],source)
            conn.stage.assert_not_called()
            conn.apply.assert_not_called()
            conn.run.return_value = b'1001011'
            self.assertFalse(m.observe())
            conn.run.return_value = b'private unexpected output'
            with self.assertRaises(ValueError):
                m.observe()
            self.assertNotIn('private',str(output.call_args_list))


@skipUnless(os.getenv('LINKED_CADDY_LAB'), 'explicit isolated Caddy only')
class LocalGate(TestCase):
    """No production adapter. A separate loopback Caddy with a private admin socket."""
    def test_lease(self):
        import http.client
        import http.server
        import socket
        import subprocess
        import threading
        binary = Path(os.environ['LINKED_CADDY_LAB']).resolve()
        self.assertEqual(m.hashlib.sha256(binary.read_bytes()).hexdigest(),
                         '4ef1f68c70219536b2711fd16547a79841a2dec2d6b4e56b1e3e5e9da76028e6')
        started, finish = threading.Event(), threading.Event()
        writes = []

        class App(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                started.set()
                finish.wait(15)
                writes.append(self.path)
                self.do_GET()

            def do_GET(self):
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'upstream')

            def log_message(self,*args):
                pass

        with tempfile.TemporaryDirectory() as tmp, http.server.ThreadingHTTPServer(('127.0.0.1',0), App) as app:
            threading.Thread(target=app.serve_forever,daemon=True).start()
            with socket.socket() as port:
                port.bind(('127.0.0.1',0))
                p = port.getsockname()[1]
            cfg = Path(tmp)/'Caddyfile'
            env = dict(HOME=tmp, XDG_CONFIG_HOME=tmp, XDG_DATA_HOME=tmp)
            sock = 'unix/'+tmp+'/admin.sock'
            def config(expires=0):
                cfg.write_text('''{
 admin %s
 auto_https off
 persist_config off
}
http://lesson.test:%d {
 bind 127.0.0.1
 @closed expression `int({time.now.unix}) < %d && !({http.request.method} == "GET" && {http.request.uri} == "/api/health")`
 handle @closed {
  header Retry-After 5
  respond "busy" 503
 }
 handle {
  reverse_proxy 127.0.0.1:%d {
   flush_interval -1
  }
 }
}
http://other.test:%d {
 bind 127.0.0.1
 respond "other" 200
}
''' % (sock,p,expires,app.server_port,p))

            def request(path,method='GET',host='lesson.test'):
                c = http.client.HTTPConnection('127.0.0.1',p,timeout=16)
                try:
                    c.request(method,path,headers={'Host':host})
                    res = c.getresponse()
                    return res.status,res.read(),res.getheader('Retry-After')
                finally:
                    c.close()

            def reload(expires):
                config(expires)
                subprocess.run([binary,'reload','--address',sock,'--config',cfg],
                               env=env,cwd=tmp,capture_output=True,check=True,timeout=5)

            config()
            proc = subprocess.Popen([binary,'run','--config',cfg], env=env,cwd=tmp,
                                    stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                for _ in range(50):
                    try:
                        if request('/api/health')[0] == 200:
                            break
                    except OSError:
                        time.sleep(.05)
                self.assertEqual(request('/class')[0],200)
                old = []
                writer = threading.Thread(target=lambda: old.append(request('/save','POST')))
                writer.start()
                self.assertTrue(started.wait(2))
                reload(int(time.time())+30)
                for method,path in [('GET','/class'),('POST','/save'),('POST','/api/health'),
                                    ('GET','/api/health?x=1'),('GET','/events')]:
                    self.assertEqual(request(path,method),(503,b'busy','5'))
                self.assertEqual(request('/api/health'),(200,b'upstream',None))
                self.assertEqual(request('/class',host='other.test')[1],b'other')
                self.assertTrue(writer.is_alive())
                finish.set()
                writer.join(3)
                self.assertEqual(old,[(200,b'upstream',None)])
                self.assertEqual(writes,['/save'])
                reload(0)  # rollback
                self.assertEqual(request('/class')[0],200)
                reload(int(time.time())+3)
                self.assertEqual(request('/class')[0],503)
                time.sleep(3.2)  # lost controller, no cleanup request
                self.assertEqual(request('/class')[0],200)
            finally:
                finish.set()
                proc.terminate()
                try:
                    proc.wait(3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                app.shutdown()


if __name__ == '__main__':
    main()
