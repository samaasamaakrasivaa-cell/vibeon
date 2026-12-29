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


if __name__ == '__main__':
    main()
