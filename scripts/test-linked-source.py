import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, main, mock
import tempfile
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
        self.api = dict(command=self.command, atomic_write=Path.write_text)
        for target in [mock.patch.object(m.time, 'sleep'), mock.patch.object(m.signal, 'alarm'),
                       mock.patch.object(m, 'runtime', return_value={'APP_VERSION':self.r.sha}),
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
        self.assertEqual(m.restart.call_args.args[-1], {'APP_VERSION':self.r.sha})

    def test_drift(self):
        m.runtime.return_value = {'APP_VERSION':'b'*40}
        with self.assertRaises(ValueError):
            self.run_toggle()
        m.restart.assert_not_called()

    def test_window(self):
        for offset in (-61, 5):
            with self.assertRaises(ValueError):
                m.window(str(int(self.now)+offset))

    def test_same(self):
        self.assertEqual(m.toggle(self.r, self.api, self.now, '0'), 'unchanged')
        m.restart.assert_not_called()


if __name__ == '__main__':
    main()
