"""Exercise the kernel boundary without relying on the AST or socket patch."""
import os
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import patch

import lab_runner


class IsolationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.data = Path(tmp.name)

    def test_missing_backend_never_executes(self):
        with patch('sys.platform', 'unsupported'):
            out = lab_runner.run_sandboxed('print(123)', data_dir=self.data)
        self.assertFalse(out['ok'])
        self.assertIn('隔离', out['error'])
        self.assertEqual(out.get('errorCode'), 'ISOLATION_UNAVAILABLE')

    def test_changed_copy_never_launches(self):
        import hashlib
        import lab_isolation
        expected = hashlib.sha256(b'breadth-year.json\0' + hashlib.sha256(b'{}').digest()).hexdigest()
        (self.data / 'breadth-year.json').write_bytes(b'{}')
        def corrupt(source, target, directory):
            target.write_bytes(b'{ }')
        with patch.object(lab_isolation, '_copy', corrupt), patch('lab_isolation.shutil.copyfile') as runtime:
            out = lab_runner.run_sandboxed('print(1)', data_dir=self.data, expected_digest=expected)
            self.assertEqual(out.get('errorCode'), 'SNAPSHOT_CONFLICT')
            runtime.assert_not_called()

    def test_os_boundary(self):
        secret = self.data / 'private.txt'
        secret.write_text('private')
        (self.data / 'breadth-year.json').write_text('{}')
        with socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen()
            probe = f"""
import os, sys, subprocess, socket
assert 'LAB_SECRET' not in os.environ
assert open('data/breadth-year.json').read() == '{{}}'
for action in (lambda: open({str(secret)!r}), lambda: open('data/private.txt'),
               lambda: open('data/breadth-year.json','w'), lambda: open('new','w'),
               lambda: subprocess.run([sys.executable, '-V']),
               lambda: socket.create_connection({listener.getsockname()!r}, 2)):
    try:
        action()
    except OSError:
        continue
    raise AssertionError('unexpected access: ' + str(action.__code__.co_firstlineno))
print('denied')
"""
            import lab_isolation
            with patch.dict(os.environ, LAB_SECRET='secret'):
                status, output = lab_isolation.execute(probe, '', self.data, 10, 4096)
            self.assertEqual((status, output.strip()), (0, b'denied'), output)
    def test_reject_linked_data(self):
        private = self.data / 'private'
        private.write_text('secret')
        alias = self.data / 'breadth-year.json'
        os.link(private, alias)
        out = lab_runner.run_sandboxed('print(1)', data_dir=self.data)
        self.assertFalse(out['ok'])
        self.assertIn('隔离', out['error'])
        alias.unlink()
        try:
            alias.symlink_to(private)
        except OSError:
            return  # non-developer accounts on Windows cannot create symlinks
        self.assertFalse(lab_runner.run_sandboxed('print(1)', data_dir=self.data)['ok'])

    def test_memory_and_cleanup(self):
        with tempfile.TemporaryDirectory() as jobs, patch.object(tempfile, 'tempdir', jobs):
            out = lab_runner.run_sandboxed('x = [0] * 150000000', data_dir=self.data)
            self.assertFalse(out['ok'])
            self.assertRegex(out['error'], 'MemoryError|资源上限')
            self.assertEqual(list(Path(jobs).iterdir()), [])

    def test_backend_exit_before_bootstrap_is_not_script_failure(self):
        with patch('lab_isolation.execute', return_value=(1, b'backend failed')):
            out = lab_runner.run_sandboxed('print(1)', data_dir=self.data)
        self.assertEqual(out.get('errorCode'), 'ISOLATION_UNAVAILABLE')

    def test_linux_policy(self):
        import lab_isolation
        with patch('sys.platform', 'linux'), patch('subprocess.Popen') as popen:
            with patch('shutil.which', return_value=None):
                out = lab_runner.run_sandboxed('print(1)', data_dir=self.data)
            self.assertFalse(out['ok'])
            popen.assert_not_called()
        compile(lab_isolation.LINUX_POLICY, '<policy>', 'exec')
    @unittest.skipUnless(os.name == 'nt', 'Windows token')
    def test_token_verification_failure_stops_suspended_process(self):
        with patch('lab_windows._verify', side_effect=OSError), patch('lab_windows.K.ResumeThread') as resume:
            out = lab_runner.run_sandboxed('print(1)', data_dir=self.data)
            self.assertIn('隔离', out['error'])
            resume.assert_not_called()
