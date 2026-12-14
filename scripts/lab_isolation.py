"""Prepare a task-specific input tree; never launch an unconfined interpreter."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile

MEMORY = 512 * 1024 * 1024
CACHE = re.compile(r'[0-9]{6}-[0-9-]+\.json')


class SnapshotConflict(Exception):
    pass


def _validate(path, directory=False):
    info = path.lstat()
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    if (not expected(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400
            or not directory and (info.st_nlink != 1 or info.st_size > 64 * 1024 * 1024)):
        raise ValueError('unsafe data path')
    return info


def _opened_path(src):
    # Compare the open handle (not another lookup of the pathname) with the
    # validated directory, including if a junction was swapped during staging.
    if sys.platform == 'win32':
        import ctypes as c
        import msvcrt
        buf = c.create_unicode_buffer(32768)
        handle = c.c_void_p(msvcrt.get_osfhandle(src.fileno()))
        size = c.windll.kernel32.GetFinalPathNameByHandleW(handle, buf, len(buf), 0)
        if not 0 < size < len(buf):
            raise OSError('cannot verify input handle')
        return Path(buf.value.removeprefix('\\\\?\\'))
    return Path(os.readlink(f'/proc/self/fd/{src.fileno()}'))


def _copy(source, target, expected_dir):
    before = _validate(source)
    with source.open('rb') as src:
        if (_opened_path(src) != expected_dir / source.name
                or not os.path.samestat(before, os.fstat(src.fileno()))):
            raise SnapshotConflict('changed input')
        with target.open('xb') as dst:
            remaining = before.st_size
            while remaining:
                block = src.read(min(remaining, 1024 * 1024))
                if not block:
                    raise SnapshotConflict('short input')
                dst.write(block)
                remaining -= len(block)
            if src.read(1) or os.fstat(src.fileno()).st_mtime_ns != before.st_mtime_ns:
                raise SnapshotConflict('changed input')


def _snapshot(source, dest):
    canonical = source.resolve(strict=True)
    for parent in reversed(source.parents):
        _validate(parent, True)
    _validate(source, True)
    cache = source / 'research-cache'
    (dest / 'research-cache').mkdir(parents=True)
    breadth = source / 'breadth-year.json'
    if os.path.lexists(breadth):
        _copy(breadth, dest / breadth.name, canonical)
    if os.path.lexists(cache):
        _validate(cache, True)
        for path in cache.iterdir():
            if CACHE.fullmatch(path.name):
                _copy(path, dest / cache.name / path.name, canonical / cache.name)


def _staged_digest(dest):
    # Same ASCII path order and fixed-size per-file hashes as Node hashSnapshot.
    digest = hashlib.sha256()
    for path in sorted(dest.rglob('*'), key=lambda p: p.relative_to(dest).as_posix()):
        if path.is_dir():
            continue
        digest.update(path.relative_to(dest).as_posix().encode('ascii') + b'\0')
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def execute(bootstrap, code, data, timeout, cap, expected_digest=None):
    if sys.platform == 'win32':
        from lab_windows import launch
    elif sys.platform == 'linux':
        launch = _linux
        bootstrap = LINUX_POLICY + bootstrap
    else:
        raise RuntimeError('unsupported isolation platform')
    with tempfile.TemporaryDirectory(prefix='lab-job-') as tmp:
        root = Path(tmp)
        dest = root / 'data'
        try:
            _snapshot(Path(data).absolute(), dest)
            if expected_digest is not None and _staged_digest(dest) != expected_digest:
                raise SnapshotConflict('staged data differs')
        except FileNotFoundError as exc:
            raise SnapshotConflict('missing input') from exc
        shutil.copyfile(Path(__file__).with_name('lab_runtime.py'), root / 'lab_runtime.py')
        (root / 'bootstrap.py').write_text(bootstrap, encoding='utf-8')
        (root / 'script.py').write_text(code, encoding='utf-8')
        return launch(root, timeout, cap, MEMORY)

# Installed inside the new namespaces, before importing the lab or compiling
# user code. Default EPERM, including socket, clone, execve and namespace APIs.
LINUX_POLICY = r"""
def _confine():
    import ctypes as c
    import errno
    sec = c.CDLL('libseccomp.so.2')
    sec.seccomp_init.restype = c.c_void_p
    ctx = c.c_void_p(sec.seccomp_init(0x50000 | errno.EPERM))
    if not ctx:
        raise RuntimeError('seccomp init')
    calls = b'''read readv pread64 write writev close lseek fstat stat lstat
        newfstatat statx open openat access faccessat getdents64 readlink readlinkat
        mmap munmap mremap mprotect madvise brk futex getrandom getcwd getpid gettid
        getuid geteuid getgid getegid uname ioctl fcntl clock_gettime gettimeofday
        rt_sigaction rt_sigreturn rt_sigprocmask sigaltstack exit exit_group
        sched_yield poll ppoll select pselect6 dup dup2 dup3 sysinfo times
        getrusage sched_getaffinity clock_nanosleep nanosleep'''
    for call in calls.split():
        nr = sec.seccomp_syscall_resolve_name(call)
        if nr >= 0 and sec.seccomp_rule_add(ctx, 0x7fff0000, nr, 0):
            raise RuntimeError('seccomp rule')
    if sec.seccomp_load(ctx):
        raise RuntimeError('seccomp load')
    sec.seccomp_release(ctx)
_confine()
del _confine
"""


def _linux(root, timeout, cap, memory):
    import selectors
    import signal
    import subprocess
    import time

    bwrap = shutil.which('bwrap', path='/usr/bin:/bin')
    prlimit = shutil.which('prlimit', path='/usr/bin:/bin')
    exe = Path(sys.executable).resolve()
    if not bwrap or not prlimit or exe.parent not in (Path('/usr/bin'), Path('/usr/local/bin')):
        raise RuntimeError('requires bwrap, prlimit and system Python')
    cmd = [bwrap, '--die-with-parent', '--unshare-all', '--cap-drop', 'ALL']
    for lib in ('/lib', '/lib64', '/usr/lib', '/usr/lib64', '/usr/local/lib'):
        if os.path.isdir(lib):
            cmd.extend(['--ro-bind', lib, lib])
    cmd.extend(['--ro-bind', str(exe), str(exe), '--ro-bind', prlimit, prlimit,
                '--ro-bind', str(root), '/work', '--chdir', '/work', '--remount-ro', '/',
                '--', prlimit, f'--as={memory}:{memory}', f'--cpu={timeout}:{timeout}',
                '--core=0:0', '--fsize=0:0', '--nofile=64:64', '--', str(exe),
                '-I', '-B', '-S', '-u', '-X', 'utf8', 'bootstrap.py'])
    with subprocess.Popen(cmd, env={}, cwd=root, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          start_new_session=True) as proc, selectors.DefaultSelector() as events:
        try:
            deadline = time.monotonic() + timeout
            output = bytearray()
            if proc.stdout is None:
                raise OSError('missing output pipe')
            events.register(proc.stdout, selectors.EVENT_READ)
            while True:
                left = deadline - time.monotonic()
                if left <= 0 or not events.select(left):
                    raise TimeoutError
                block = os.read(proc.stdout.fileno(), min(65536, cap + 1 - len(output)))
                if not block:
                    break
                output.extend(block)
                if len(output) > cap:
                    raise OverflowError
            try:
                return proc.wait(timeout=max(0, deadline - time.monotonic())), bytes(output)
            except subprocess.TimeoutExpired:
                raise TimeoutError from None
        finally:
            if sys.platform == 'linux' and proc.returncode is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass