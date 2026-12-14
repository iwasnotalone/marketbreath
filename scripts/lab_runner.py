"""Sandbox executor for AI-generated research scripts.

Contract (stdin -> stdout):
    in : {"code": "...", "timeout": 300}
    out: {"ok": true,  "result": {"tables": [...], "summary": "...", "notes": [...],
                                  "charts": [...], "snapshot": {...}, "codeHash": "..."}}
       | {"ok": false, "error": "..."}

The AST and lab_runtime policies supplement a mandatory OS sandbox. All results
and diagnostics share one bounded pipe; user code has no writable result file.
"""
import ast
import hashlib
import json
import os
import sys

import lab_isolation

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)
PYTHON_BIN = sys.executable or 'python'
DEFAULT_TIMEOUT = 300
MAX_TIMEOUT = 300
MIN_TIMEOUT = 5
MAX_OUTPUT_BYTES = 1024 * 1024          # 1 MB
MAX_CODE_BYTES = 256 * 1024

# --------------------------------------------------------------------------- #
# AST static check
# --------------------------------------------------------------------------- #

BANNED_MODULES = frozenset({
    'subprocess', 'os', 'sys', 'socket', 'ctypes', 'urllib', 'urllib.request',
    'urllib3', 'requests', 'httpx', 'aiohttp', 'http', 'ftplib', 'telnetlib',
    'smtplib', 'poplib', 'imaplib', 'xmlrpc', 'importlib', 'imp', 'multiprocessing',
    'threading', 'concurrent', 'asyncio', 'shutil', 'pickle', 'pickletools',
    'marshal', 'shelve', 'dbm', 'sqlite3', 'fcntl', 'resource', 'pty', 'popen2',
    'commands', 'webbrowser', 'tempfile', 'glob', 'fileinput', 'platform',
    'signal', 'mmap', 'builtins', '_thread', 'gc', 'sysconfig', 'site',
    'distutils', 'setuptools', 'pip', 'pkgutil', 'runpy', 'code', 'codeop',
    'this', 'antigravity', 'turtle', 'tkinter', 'wsgiref', 'socketserver',
    'selectors', 'ssl', 'weakref', 'tracemalloc', 'pathlib', 'io',
})
# ``open`` lives in builtins, so ``from builtins import open`` is covered by the
# banned module too.
BANNED_CALL_NAMES = frozenset({
    'eval', 'exec', 'compile', '__import__', 'globals', 'locals', 'vars',
    'input', 'breakpoint', 'exit', 'quit', 'help', 'setattr', 'delattr',
    'getattr', 'open', 'execfile', 'reload',
})
# Attribute *names* that signal escape attempts on any object (os.system, obj.execv...).
BANNED_ATTRS = frozenset({'system', 'popen', 'fork', 'execv', 'execve', 'spawn'})
ALLOWED_FROM_LAB = frozenset({'load_bars', 'market_breadth', 'output', 'snapshot', 'LabError'})
# Pure-computation stdlib that is safe to import inside the sandbox.
SAFE_MODULES = frozenset({
    'math', 'statistics', 'decimal', 'datetime', 'collections', 'itertools',
    'functools', 'json', 'bisect', 'fractions', 'operator', 're', 'typing',
    'dataclasses', 'enum', 'heapq', 'string', 'copy', 'random', 'numbers', 'array',
})


class SecurityError(Exception):
    pass


class SecurityChecker(ast.NodeVisitor):
    """Reject constructs that could break out of the runtime. Whitelist-oriented:
    imports must be in SAFE_MODULES or ``lab``; calls to banned names are refused."""

    def __init__(self):
        self.problems = []
        self.loop_depth = 0

    def _reject(self, node, message):
        line = getattr(node, 'lineno', '?')
        self.problems.append(f'第 {line} 行：{message}')

    # ---- imports -------------------------------------------------------- #
    def visit_Import(self, node):
        for alias in node.names:
            self._check_module(node, alias.name)
        self.generic_visit(node)

    def visit_ImportFrom(self, node):
        module = node.module or ''
        if node.level and node.level > 0:
            self._reject(node, '禁止相对导入')
        if module == 'lab':
            for alias in node.names:
                if alias.name not in ALLOWED_FROM_LAB:
                    self._reject(node, f'lab 模块不提供 {alias.name}')
        else:
            self._check_module(node, module)
        self.generic_visit(node)

    def _check_module(self, node, module):
        root = module.split('.')[0]
        if root == 'lab' and module == 'lab':
            return
        if root in BANNED_MODULES or module in BANNED_MODULES:
            self._reject(node, f'禁止导入模块 {module}')
        elif module not in SAFE_MODULES:
            self._reject(node, f'未在白名单内的模块 {module}')

    # ---- calls ---------------------------------------------------------- #
    def visit_Call(self, node):
        func = node.func
        name = None
        if isinstance(func, ast.Name):
            name = func.id
        elif isinstance(func, ast.Attribute):
            name = func.attr
        if name == 'open':
            self._check_open(node)
        elif name in BANNED_CALL_NAMES:
            self._reject(node, f'禁止调用 {name}()')
        elif name in BANNED_ATTRS:
            self._reject(node, f'禁止调用危险方法 {name}()')
        self.generic_visit(node)

    def _check_open(self, node):
        mode = None
        if len(node.args) >= 2 and isinstance(node.args[1], ast.Constant):
            mode = node.args[1].value
        for kw in node.keywords:
            if kw.arg == 'mode' and isinstance(kw.value, ast.Constant):
                mode = kw.value.value
        if mode is None:
            # Bare open(path) is read mode against the whitelist; still allow only a
            # string *literal* path so it cannot be smuggled from a variable.
            if node.args and not isinstance(node.args[0], ast.Constant):
                self._reject(node, 'open() 的路径必须是字符串字面量')
            return
        if not isinstance(mode, str) or any(ch in mode for ch in 'wax+'):
            self._reject(node, 'open() 只允许只读模式（不得写盘）')

    # ---- dunder access -------------------------------------------------- #
    def visit_Attribute(self, node):
        if node.attr.startswith('__') or node.attr in ('mro', 'func_globals', 'gi_frame',
                                                       'f_globals', 'f_locals', 'cr_frame',
                                                       'tb_frame', 'f_back'):
            self._reject(node, f'禁止访问属性 {node.attr}')
        self.generic_visit(node)

    def visit_Name(self, node):
        if node.id.startswith('__') and node.id.endswith('__'):
            self._reject(node, f'禁止引用 {node.id}')
        self.generic_visit(node)

    # ---- infinite loops ------------------------------------------------- #
    def visit_While(self, node):
        if (isinstance(node.test, ast.Constant) and node.test.value is True
                and not node.orelse):
            self._reject(node, '禁止无条件的 while True 死循环')
        self.generic_visit(node)

    # ---- misc risky constructs ----------------------------------------- #
    def visit_Global(self, node):
        self.generic_visit(node)

    def visit_With(self, node):
        self.generic_visit(node)

    def visit_AsyncFunctionDef(self, node):
        self._reject(node, '禁止定义 async 函数')

    def visit_Await(self, node):
        self._reject(node, '禁止 await')

    def visit_YieldFrom(self, node):
        self.generic_visit(node)


def static_check(code):
    """Parse and vet ``code``; return None on success, raise SecurityError otherwise."""
    if not isinstance(code, str) or not code.strip():
        raise SecurityError('脚本为空')
    if len(code.encode('utf-8')) > MAX_CODE_BYTES:
        raise SecurityError(f'脚本超过 {MAX_CODE_BYTES} 字节上限')
    try:
        tree = ast.parse(code, filename='<lab>')
    except SyntaxError as exc:
        raise SecurityError(f'语法错误：第 {exc.lineno} 行 {exc.msg}') from None

    checker = SecurityChecker()
    checker.visit(tree)
    if checker.problems:
        raise SecurityError('静态检查失败：' + '；'.join(checker.problems[:12]))

    # Reject top-level ``raise SystemExit`` etc. are handled by BANNED_CALL_NAMES.
    for node in ast.walk(tree):
        # No file writes via method names on arbitrary objects (e.g. pathlib.write_text)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if node.func.attr in ('write_text', 'write_bytes', 'touch', 'unlink',
                                  'mkdir', 'rename', 'replace'):
                raise SecurityError(
                    f'静态检查失败：第 {node.lineno} 行 禁止写盘方法 {node.func.attr}()')
    return None


# --------------------------------------------------------------------------- #
# Child process bootstrap
# --------------------------------------------------------------------------- #

_CHILD_BOOTSTRAP = r'''
import json, os as _os, sys

lab_dir = _os.getcwd()
script_path = 'script.py'
data_dir = _os.path.join(lab_dir, 'data')

# AppContainer denies GetFinalPathNameByHandle on inaccessible ancestors.
# Only the immutable, link-free task tree is eligible for lexical resolution.
if sys.platform == 'win32':
    import pathlib
    from pathlib import Path
    def _snapshot_resolve(self, strict=False):
        path = Path(_os.path.abspath(self))
        if path != Path(lab_dir) and Path(lab_dir) not in path.parents:
            raise PermissionError('outside snapshot')
        if strict:
            path.stat()
        return path
    pathlib.WindowsPath.resolve = _snapshot_resolve

# Restrict importable modules to the stdlib: keep stdlib + DLL paths and our runtime
# dir, dropping site-packages. Restoring them for this interpreter (not a fresh one)
# keeps start-up cheap while still making third-party imports impossible.
_base = sys.base_prefix.lower()
_exec = _os.path.dirname(sys.executable).lower()


def _is_stdlib(p):
    low = p.lower()
    # On this Windows build site-packages lives *under* base_prefix, so the prefix
    # check alone would keep it. Strip it explicitly -- third-party packages (requests,
    # akshare, numpy, ...) must not be importable inside the sandbox.
    if 'site-packages' in low or 'dist-packages' in low:
        return False
    return low.startswith(_base) or low.startswith(_exec)


_keep = [p for p in sys.path if p and _is_stdlib(p)]
sys.path[:] = [lab_dir] + _keep

import lab_runtime
lab_runtime._harden()
lab_runtime._configure(data_dir)
# Expose the runtime to user code as `lab` (from lab import load_bars, output, ...).
sys.modules['lab'] = lab_runtime

# Build a locked-down builtins namespace *for the user module only*. We do not touch
# the interpreter's real builtins; the compiled code sees this dict as __builtins__.
import builtins as _bi
_SAFE = ('abs','all','any','bool','dict','divmod','enumerate','filter','float','format',
         'frozenset','int','isinstance','issubclass','iter','len','list','map','max',
         'min','next','print','range','repr','reversed','round','set','sorted','str',
         'sum','tuple','type','zip','chr','ord','hex','oct','bin','pow','slice',
         'BaseException','Exception','ValueError','TypeError','KeyError','IndexError',
         'ZeroDivisionError','RuntimeError','ArithmeticError','StopIteration',
         'NotImplementedError','AssertionError','AttributeError','NameError',
         'OverflowError','ImportError','LookupError','OSError','SystemError',
         'UnicodeDecodeError','UnicodeEncodeError','FloatingPointError',
         'None','True','False')
_safe_bi = {n: getattr(_bi, n) for n in _SAFE if hasattr(_bi, n)}
# `import` statements compile to a __builtins__['__import__'] lookup, so the restricted
# namespace must carry it. It is safe here: sys.path holds only stdlib + the lab dir,
# and AST/static check already vetted every import in the user source.
_safe_bi['__import__'] = _bi.__import__

_user_globals = {'__name__': '__main__', '__builtins__': _safe_bi}

# A launcher (e.g. bwrap) may exit without ever entering the sandbox.
sys.stdout.buffer.write(b'\x1dlab-ready\x1d')
sys.stdout.buffer.flush()
error = None
ok = False
try:
    with open(script_path, 'r', encoding='utf-8') as fh:
        source = fh.read()
    compiled = compile(source, '<lab-script>', 'exec')
    exec(compiled, _user_globals)
    ok = True
except BaseException as exc:
    error = ('%s: %s' % (type(exc).__name__, exc)).strip()

collected = None
snap = None
if ok:
    try:
        collected = lab_runtime.collected()
        snap = lab_runtime.snapshot()
    except BaseException as exc:
        ok = False
        error = '结果收集失败：%s: %s' % (type(exc).__name__, exc)

payload = {'ok': ok, 'error': error, 'collected': collected, 'snapshot': snap}
try:
    sys.stdout.buffer.write(b'\x1e' + json.dumps(payload, ensure_ascii=False).encode('utf8'))
except BaseException:
    sys.exit(3)
sys.exit(0 if ok else 1)
'''


def run_sandboxed(code, timeout=DEFAULT_TIMEOUT, data_dir=None, python_bin=None, expected_digest=None):
    static_check(code)
    timeout = _clamp_timeout(timeout)
    data_dir = os.path.abspath(data_dir or os.path.join(PROJECT_ROOT, 'data'))
    if python_bin and python_bin != PYTHON_BIN:
        return {'ok': False, 'error': '隔离执行器不允许替换解释器'}
    try:
        status, raw = lab_isolation.execute(_CHILD_BOOTSTRAP, code, data_dir, timeout, MAX_OUTPUT_BYTES,
                                            expected_digest=expected_digest)
    except lab_isolation.SnapshotConflict:
        return {'ok': False, 'errorCode': 'SNAPSHOT_CONFLICT', 'error': '行情副本与绑定快照不一致'}
    except TimeoutError:
        return {'ok': False, 'error': f'脚本执行超时（{timeout} 秒），已终止'}
    except OverflowError:
        return {'ok': False, 'error': f'脚本输出超过 {MAX_OUTPUT_BYTES} 字节上限，已终止'}
    except Exception as exc:
        return {'ok': False, 'errorCode': 'ISOLATION_UNAVAILABLE',
                'error': f'无法建立或维持系统隔离，拒绝执行（{type(exc).__name__}）'}
    try:
        if b'\x1dlab-ready\x1d' not in raw:
            return {'ok': False, 'errorCode': 'ISOLATION_UNAVAILABLE', 'error': '隔离环境未就绪，拒绝执行'}
        _, marker, body = raw.rpartition(b'\x1e')
        if not marker or status not in (0, 1):
            return {'ok': False, 'error': '隔离进程异常退出或超过资源上限'}
        payload = json.loads(body)
        if status or payload.get('ok') is not True:
            return {'ok': False, 'error': payload.get('error') or '脚本执行失败'}
        code_hash = hashlib.sha256(code.encode('utf-8')).hexdigest()
        collected = payload.get('collected') or {}
        snapshot = payload.get('snapshot') or {'asOf': None, 'source': None}
        result = {
            'tables': collected.get('table', []),
            'summary': '\n'.join(e['text'] for e in collected.get('summary', [])),
            'notes': collected.get('note', []),
            'charts': collected.get('chart', []),
            'snapshot': snapshot,
            'codeHash': code_hash,
        }
        return {'ok': True, 'result': result}
    except (ValueError, TypeError, AttributeError, KeyError, RecursionError):
        return {'ok': False, 'error': '隔离进程返回无效结果'}


def _clamp_timeout(value):
    try:
        value = int(value)
    except (TypeError, ValueError):
        return DEFAULT_TIMEOUT
    return max(MIN_TIMEOUT, min(MAX_TIMEOUT, value))


# --------------------------------------------------------------------------- #
# CLI: stdin JSON -> stdout JSON
# --------------------------------------------------------------------------- #

def main(stdin=None, stdout=None):
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    raw = stdin.read()
    try:
        request = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError:
        _emit(stdout, {'ok': False, 'error': '请求不是合法 JSON'})
        return 2
    if not isinstance(request, dict):
        _emit(stdout, {'ok': False, 'error': '请求必须是 JSON 对象'})
        return 2
    code = request.get('code')
    if not isinstance(code, str):
        _emit(stdout, {'ok': False, 'error': '缺少 code 字符串'})
        return 2
    try:
        outcome = run_sandboxed(code, request.get('timeout', DEFAULT_TIMEOUT),
                                 data_dir=request.get('dataDir'), expected_digest=request.get('expectedDigest'))
    except SecurityError as exc:
        _emit(stdout, {'ok': False, 'error': str(exc)})
        return 3
    except Exception as exc:                            # never leak a traceback
        _emit(stdout, {'ok': False, 'error': f'执行器内部错误：{type(exc).__name__}'})
        return 1
    _emit(stdout, outcome)
    return 0 if outcome['ok'] else 1


def _emit(stdout, payload):
    text = json.dumps(payload, ensure_ascii=False)
    if len(text.encode('utf-8')) > MAX_OUTPUT_BYTES:
        text = json.dumps({'ok': False, 'error': f'结果超过 {MAX_OUTPUT_BYTES} 字节上限'})
    stdout.write(text)
    stdout.write('\n')
    stdout.flush()


if __name__ == '__main__':
    sys.exit(main())