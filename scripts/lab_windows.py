"""Launch in a fresh capability-free AppContainer, atomically inside a job."""
import ctypes as c
from ctypes import wintypes as w
from contextlib import ExitStack
import msvcrt
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid
import zipfile

P, D, Z = c.c_void_p, w.DWORD, c.c_size_t
K = c.WinDLL('kernel32', use_last_error=True)
A = c.WinDLL('advapi32', use_last_error=True)
U = c.WinDLL('userenv', use_last_error=True)
K.CreateJobObjectW.restype = P
K.WaitForSingleObject.restype = D


class Capabilities(c.Structure):
    _fields_ = [('sid', P), ('groups', P), ('count', D), ('reserved', D)]


class Startup(c.Structure):
    _fields_ = [('cb', D), ('reserved', P), ('desktop', P), ('title', P),
                ('geometry', D * 7), ('flags', D), ('show', w.WORD),
                ('length', w.WORD), ('reserved2', P), ('stdin', P),
                ('stdout', P), ('stderr', P), ('attributes', P)]


class Process(c.Structure):
    _fields_ = [('process', P), ('thread', P), ('pid', D), ('tid', D)]


class Basic(c.Structure):
    _fields_ = [('cpu', c.c_int64), ('job_cpu', c.c_int64), ('flags', D),
                ('minimum', Z), ('maximum', Z), ('active', D), ('affinity', Z),
                ('priority', D), ('scheduling', D)]


class Limits(c.Structure):
    _fields_ = [('basic', Basic), ('io', c.c_uint64 * 6), ('memory', Z),
                ('job_memory', Z), ('peak', Z), ('job_peak', Z)]


def check(success):
    if not success:
        raise c.WinError(c.get_last_error())


def _runtime(root):
    # Never grant the package SID rights on Python's installation or the repo.
    base = Path(sys.base_prefix)
    tag = 'python%d%d' % sys.version_info[:2]
    for name in ('python.exe', tag + '.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'):
        if name == 'vcruntime140_1.dll' and not (base / name).exists():
            continue
        shutil.copyfile(base / name, root / name)
    for name in ('_socket', '_decimal', '_bz2', '_lzma', 'select', 'unicodedata'):
        src = base / 'DLLs' / (name + '.pyd')
        if src.is_file():
            shutil.copyfile(src, root / src.name)
    lib = base / 'Lib'
    with zipfile.ZipFile(root / (tag + '.zip'), 'w') as archive:
        for package in ('', 'collections', 'encodings', 'importlib', 'json', 're', 'urllib'):
            for src in (lib / package).glob('*.py'):
                archive.write(src, src.relative_to(lib))
    (root / (tag + '._pth')).write_text(tag + '.zip\n.\n', encoding='ascii')


def _package(stack, root):
    sid = P()
    name = 'Lab.' + uuid.uuid4().hex
    hr = U.CreateAppContainerProfile(name, name, name, None, 0, c.byref(sid))
    if hr != 0:
        raise OSError('AppContainer SID: %x' % hr)
    def cleanup():
        if U.DeleteAppContainerProfile(name) != 0:
            raise OSError('AppContainer cleanup failed')

    stack.callback(cleanup)
    stack.callback(A.FreeSid, sid)
    text = w.LPWSTR()
    check(A.ConvertSidToStringSidW(sid, c.byref(text)))
    stack.callback(K.LocalFree, text)
    if not text.value:
        raise OSError('missing SID')
    system = Path(os.environ['SystemRoot']) / 'System32'
    subprocess.run([str(system / 'icacls.exe'), str(root), '/grant',
                    '*' + text.value + ':(OI)(CI)(RX)'], check=True, timeout=10,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   creationflags=subprocess.CREATE_NO_WINDOW)
    return Capabilities(sid, None, 0, 0)


def _job(stack, timeout, memory):
    job = P(K.CreateJobObjectW(None, None))
    check(job)
    stack.callback(K.CloseHandle, job)
    limits = Limits()
    # KILL_ON_JOB_CLOSE | PROCESS_MEMORY | ACTIVE_PROCESS | PROCESS_TIME
    limits.basic.flags = 0x2000 | 0x100 | 8 | 2
    limits.basic.active = 1
    limits.basic.cpu = timeout * 10_000_000
    limits.memory = memory
    check(K.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits)))
    return job


def _attributes(stack, entries):
    length = Z()
    K.InitializeProcThreadAttributeList(None, len(entries), 0, c.byref(length))
    buf = c.create_string_buffer(length.value)
    check(K.InitializeProcThreadAttributeList(buf, len(entries), 0, c.byref(length)))
    stack.callback(K.DeleteProcThreadAttributeList, buf)
    for key, value in entries.items():
        check(K.UpdateProcThreadAttribute(buf, 0, Z(key), c.byref(value), Z(c.sizeof(value)), None, None))
    return c.addressof(buf)


def _verify(proc, job, package):
    """Do not resume until the kernel confirms the exact job and package."""
    member = w.BOOL()
    check(K.IsProcessInJob(proc, job, c.byref(member)))
    token = P()
    check(A.OpenProcessToken(proc, 8, c.byref(token)))  # TOKEN_QUERY
    try:
        length = D()
        container = D()
        sid = c.create_string_buffer(256)
        groups = c.create_string_buffer(256)
        for kind, value in ((29, container), (30, groups), (31, sid)):
            check(A.GetTokenInformation(token, kind, c.byref(value), c.sizeof(value), c.byref(length)))
        actual = P.from_buffer(sid)
        if not (member.value and container.value == 1 and not D.from_buffer(groups).value
                and actual and A.EqualSid(actual, P(package.sid))):
            raise OSError('invalid sandbox token')
    finally:
        K.CloseHandle(token)


def _collect(proc, reader, timeout, cap):
    deadline = time.monotonic() + timeout
    output = bytearray()
    pipe = P(msvcrt.get_osfhandle(reader))
    done = False
    while True:
        available = D()
        if not K.PeekNamedPipe(pipe, None, 0, None, c.byref(available), None):
            if c.get_last_error() != 109:  # ERROR_BROKEN_PIPE
                check(False)
        if available.value:
            output.extend(os.read(reader, min(available.value, cap + 1 - len(output))))
            if len(output) > cap:
                raise OverflowError
        elif done:
            break
        if time.monotonic() >= deadline:
            raise TimeoutError
        state = K.WaitForSingleObject(proc, 0 if available.value else 5)
        check(state in (0, 258))
        done = state == 0
    status = D()
    check(K.GetExitCodeProcess(proc, c.byref(status)))
    return status.value, bytes(output)


def launch(root, timeout, cap, memory):
    _runtime(root)
    with ExitStack() as stack:
        package = _package(stack, root)
        job = _job(stack, timeout, memory)
        reader, writer = os.pipe()
        stack.callback(os.close, reader)
        with os.fdopen(writer, 'wb') as pipe:
            handle = msvcrt.get_osfhandle(pipe.fileno())
            os.set_handle_inheritable(handle, True)
            # Only the output pipe crosses the boundary. Bind the job at creation,
            # so a dying supervisor cannot strand an unassigned child.
            entries = {0x20009: package, 0x20002: P(handle), 0x2000D: job,
                       0x2000E: D(1)}  # also prohibit child process creation
            si = Startup(cb=c.sizeof(Startup), flags=0x100, stdout=handle, stderr=handle,
                         attributes=_attributes(stack, entries))
            pi = Process()
            cmd = c.create_unicode_buffer('python.exe -I -S -B -u -X utf8 bootstrap.py')
            # The API deliberately strips profile variables. Windows requires
            # LOCALAPPDATA to construct the per-package environment.
            local = c.create_unicode_buffer(260)
            if c.WinDLL('shell32').SHGetFolderPathW(None, 28, None, 0, local):
                raise OSError('LocalAppData unavailable')
            env = c.create_unicode_buffer('LOCALAPPDATA=' + local.value + '\0SystemRoot='
                                          + os.environ['SystemRoot'] + '\0')
            # CREATE_SUSPENDED | DETACHED_PROCESS | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT
            check(K.CreateProcessW(str(root / 'python.exe'), cmd, None, None, True,
                                   0x0008040C, env, str(root), c.byref(si), c.byref(pi)))
            proc = P(pi.process)
            stack.callback(K.CloseHandle, proc)
            thread = P(pi.thread)
            stack.callback(K.CloseHandle, thread)
        try:
            _verify(proc, job, package)
            check(K.ResumeThread(thread) == 1)
            return _collect(proc, reader, timeout, cap)
        finally:
            K.TerminateJobObject(job, 1)
            check(K.WaitForSingleObject(proc, 5000) == 0)