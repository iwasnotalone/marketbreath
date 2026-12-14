"""Restricted runtime exposed to AI-generated research scripts as ``from lab import ...``.

Hard rules (see docs/ai-quant-lab.md):
  * Read-only. Only stock caches, breadth data and the two named CSI files
    are reachable, through one whitelist function: ``_read_verified``.
  * No synthetic data. Missing cache / bad code / out-of-range dates raise ValueError.
    Never interpolate, never forward-fill, never fall back to sample data.
  * Results leave the script only via ``output.table/summary/note/chart`` (buffered in
    memory, then serialised by the runner).
  * Network is disabled by monkeypatching ``socket`` before the script runs.

This module is importable on its own (for tests), but the dangerous parts -- socket
blockade, data-dir pinning -- only activate when ``lab_runner`` calls ``_harden()``
and ``_configure()`` *before* importing the user script.
"""
import bisect
import datetime
import hashlib
import json
import math
import re
import socket
from pathlib import Path

# --------------------------------------------------------------------------- #
# Constants
# --------------------------------------------------------------------------- #

SYMBOL_RE = re.compile(r'^(00|30|60|68)\d{4}$')
CACHE_DIRNAME = 'research-cache'
# breadth-*.json files this runtime is allowed to serve.
BREADTH_FILES = ('breadth-year.json',)
INDEX_FILES = {'000300.CSI': 'csi-300.json', '000985.CSI': 'csi-all-share.json'}
MAX_FILE_BYTES = 64 * 1024 * 1024       # a single cache file must not exceed this
MAX_OUTPUT_ITEMS = 2000                 # hard cap per output sink
MAX_OUTPUT_CHARS = 1024 * 1024          # 1 MB, matches runner stdout cap

# Output collectors, keyed by kind. Filled only through the ``output`` proxy.
_COLLECTED = {'table': [], 'summary': [], 'note': [], 'chart': []}
_COLLECTED_CHARS = [0]
_SNAPSHOT = {'asOf': None, 'source': None, 'symbols': {}}
_CONFIG = {'data_dir': None, 'harden': False}


class LabError(ValueError):
    """Raised for every rejection inside the lab runtime (always a ValueError subclass)."""


# --------------------------------------------------------------------------- #
# Data conventions (bind every consumer of this module)
# --------------------------------------------------------------------------- #
# Adjustment: the cache stores RAW (as-traded) OHLC in close/open/high/low plus a
# ``factor`` chain, and its own ``signalClose`` = raw / factor (前复权, backward-
# adjusted, anchored at the newest bar where factor == 1). ``load_bars`` reproduces
# that exactly: adjusted = raw / factor, and cross-checks the result against the
# cached signalClose on every row. If they ever disagree it raises rather than
# returning a mixed-convention series.
#
# Volume is returned raw and unadjusted. Scaling volume by 1/factor would be a
# convention nobody in this codebase uses; turnover should be computed as
# close * volume by the caller.
#
# Missing data: NaN/non-positive prices become None with ``valid=False`` on that row.
# Nothing is interpolated, forward-filled, or synthesised -- callers must decide.


# --------------------------------------------------------------------------- #
# Configuration (runner calls this before importing the user script)
# --------------------------------------------------------------------------- #

_ROOT = Path(__file__).resolve().parents[1]
_DEFAULT_DATA_DIR = _ROOT / 'data'


def _configure(data_dir):
    """Pin the data directory. Tests pass a temp dir; runner passes the real one."""
    _CONFIG['data_dir'] = Path(data_dir).resolve()
    _CONFIG.pop('coverage', None)
    _SNAPSHOT.update(asOf=None, source=None, symbols={})


def _data_dir():
    return _CONFIG['data_dir'] or _DEFAULT_DATA_DIR.resolve()


# --------------------------------------------------------------------------- #
# Path whitelist -- the ONLY place in this module that reads files
# --------------------------------------------------------------------------- #

_ALLOWED_FILE_RE = re.compile(r'^(?:breadth-[A-Za-z0-9_-]+|[0-9]{6}-[0-9-]+)\.json$')


def _read_verified(name):
    """Read a whitelisted, read-only JSON file. Reject anything else.

    ``name`` must be a *bare filename* inside DATA_DIR (research-cache/*.json or
    breadth-*.json). No separators, no ``..``, no absolute paths; symlinks that
    resolve outside DATA_DIR are rejected too.
    """
    if not isinstance(name, str) or not name:
        raise ValueError('数据文件名必须是非空字符串')
    if name not in INDEX_FILES.values() and not _ALLOWED_FILE_RE.match(name):
        raise ValueError(f'拒绝读取未授权文件：{name}')
    # Reject explicit traversal / absolute components regardless of the regex.
    if '/' in name or '\\' in name or '..' in name or name.startswith('.'):
        raise ValueError(f'拒绝路径穿越：{name}')

    data_dir = _data_dir()
    # Cache rows look like "<six digits>-<start>-<end>-<collected>.json"; breadth files
    # sit directly under data/. Only DATA_DIR and DATA_DIR/research-cache are roots.
    if _looks_like_cache(name):
        target = data_dir / CACHE_DIRNAME / name
    elif name in BREADTH_FILES or name in INDEX_FILES.values():
        target = data_dir / name
    else:
        raise ValueError(f'拒绝读取未授权文件：{name}')

    try:
        real_target = target.resolve(strict=True)
    except (OSError, RuntimeError) as exc:
        raise ValueError(f'缓存文件不存在或不可读：{name}') from exc

    allowed_roots = [data_dir.resolve(), (data_dir / CACHE_DIRNAME).resolve()]
    if not any(_is_within(real_target, root) for root in allowed_roots):
        raise ValueError(f'拒绝越界访问：{name}')
    if not real_target.is_file() or real_target.suffix != '.json':
        raise ValueError(f'拒绝读取非 JSON 文件：{name}')

    size = real_target.stat().st_size
    if size > MAX_FILE_BYTES:
        raise ValueError(f'缓存文件过大：{name}（{size} 字节）')
    try:
        with open(real_target, 'r', encoding='utf-8') as fh:
            return json.load(fh)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError(f'缓存文件无法解析：{name}（{type(exc).__name__}）') from exc


def _looks_like_cache(name):
    return bool(re.match(r'^[0-9]{6}-[0-9-]+\.json$', name))


def _is_within(path, root):
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _cache_dir():
    return _data_dir() / CACHE_DIRNAME


# --------------------------------------------------------------------------- #
# load_bars
# --------------------------------------------------------------------------- #

def _valid_date(value, label):
    if not isinstance(value, str) or not re.match(r'^\d{4}-\d{2}-\d{2}$', value):
        raise ValueError(f'{label} 必须为 YYYY-MM-DD 格式的日期字符串')
    try:
        parsed = datetime.date.fromisoformat(value)
    except ValueError:
        raise ValueError(f'{label} 不是合法日期：{value}') from None
    if parsed.isoformat() != value:
        raise ValueError(f'{label} 日期格式不规范：{value}')
    return value


def _coerce_date(value, label):
    """Accept date/datetime or str; normalise to ISO string or raise."""
    if isinstance(value, datetime.datetime):
        return value.date().isoformat()
    if isinstance(value, datetime.date):
        return value.isoformat()
    if value is None:
        return None
    return _valid_date(value, label)


def _is_number(x):
    return type(x) in (int, float) and math.isfinite(x)


def _verify_rows(symbol, rows):
    """Validate cache rows: strictly increasing dates, weekday-only, finite factors.
    Returns the raw cache rows untouched (no fill, no interpolation)."""
    if not isinstance(rows, list) or not rows:
        raise ValueError(f'{symbol} 缓存无有效日线数据')
    previous = ''
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError(f'{symbol} 缓存行格式异常')
        day = _valid_date(row.get('date'), '缓存日期')
        if day <= previous:
            raise ValueError(f'{symbol} 缓存日期无效、重复或无序：{day}')
        if datetime.date.fromisoformat(day).weekday() >= 5:
            raise ValueError(f'{symbol} 缓存包含周末日期：{day}')
        previous = day
    return rows


def _adjust(rows):
    """Adjust OHLC for splits/dividends so the series is comparable across time.

    The cache stores raw ``close`` (as traded) and ``signalClose`` = raw * (1/factor),
    i.e. a **backward** (前复权) series anchored at the newest bar where factor == 1.
    To match that exactly we scale each row by ``1/factor`` -- not ``factor/latest``.
    Scaling by ``factor/latest`` happens to agree on rows where factor == the latest
    factor, but diverges wherever the factor moved, which is precisely the rows that
    matter. Getting this wrong silently corrupts every return across a split.

    Volume is deliberately left raw (unadjusted); scaled volume is not what strategies
    expect and there is no agreed convention for it in this cache. Callers that need
    turnover should divide by price.
    """
    out = []
    for row in rows:
        factor = row.get('factor')
        if not _is_number(factor) or factor <= 0:
            raise ValueError(f'{row["date"]} 复权因子无效')
        scale = 1.0 / factor
        rec = {'date': row['date'], 'factor': factor}
        adj_ok = True
        for field in ('open', 'high', 'low', 'close'):
            value = row.get(field)
            if not _is_number(value) or value <= 0:
                adj_ok = False
                rec[field] = None          # no fill: expose the hole, don't invent a price
            else:
                rec[field] = value * scale
        volume = row.get('volume')
        rec['volume'] = float(volume) if _is_number(volume) and volume >= 0 else None
        # signalClose/High/Low are the cache's own adjusted series; carry them through
        # for cross-checking. Missing values stay None (never reconstructed).
        sig_ok = True
        for src, dst in (('signalClose', 'signalClose'), ('signalHigh', 'signalHigh'),
                          ('signalLow', 'signalLow')):
            value = row.get(src)
            if _is_number(value):
                rec[dst] = value
            else:
                sig_ok = False
                rec[dst] = None
        rec['valid'] = adj_ok and sig_ok
        out.append(rec)
    # Cross-check: our scaled close must equal the cache's adjusted close. A mismatch
    # means two conflicting adjustment conventions; refuse rather than mix them.
    for raw, rec in zip(rows, out):
        if not rec['valid']:
            continue
        fwd = raw.get('signalClose')
        if not (_is_number(fwd) and _is_number(rec['close'])):
            continue
        if abs(fwd - rec['close']) > max(1e-6, abs(rec['close']) * 1e-6):
            raise ValueError(f'{raw["date"]} 复权链与 signalClose 不一致，拒绝返回混合口径数据')
    return out


def _index_bars(symbol, start, end):
    name = INDEX_FILES[symbol]
    payload = _read_verified(name)
    meta = payload.get('metadata', {})
    if meta.get('code') != symbol[:6]:
        raise ValueError(f'{symbol} 指数文件代码不匹配')
    rows = _verify_rows(symbol, payload.get('records'))
    first, last = rows[0]['date'], rows[-1]['date']
    lo, hi = start or first, end or last
    if lo < first or hi > last:
        raise ValueError(f'{symbol} 指数覆盖 {first}~{last}，不覆盖 {lo}~{hi}')
    window = []
    for row in rows:
        if lo <= row['date'] <= hi:
            if not all(_is_number(row.get(k)) and row[k] > 0 for k in ('open','close','high','low')):
                raise ValueError(f'{symbol} 指数点位无效')
            window.append(dict(row, valid=True, signalClose=row['close'],
                               signalHigh=row['high'], signalLow=row['low']))
    if not window:
        raise ValueError(f'{symbol} 在 {lo}~{hi} 无有效交易日')
    _SNAPSHOT['symbols'][symbol] = dict(name=meta.get('name'), cache=name, first=first,
                                         last=last, source=meta.get('source'))
    return window


def load_bars(symbol, start=None, end=None):
    """Return chain-adjusted daily bars for a six-digit A-share code.

    Args:
        symbol: 6-digit code starting with 00/30/60/68.
        start, end: optional ISO dates (inclusive). Both optional.

    Returns a list of dicts with keys date/open/high/low/close/volume/factor/
    signalClose/signalHigh/signalLow/valid. Rows outside [start, end] are dropped,
    never filled. If [start, end] is not fully covered by the cache the call raises
    ValueError rather than returning a short, silently-truncated series.
    """
    if symbol == '000300':
        symbol = '000300.CSI'
    if not isinstance(symbol, str) or (symbol not in INDEX_FILES and not SYMBOL_RE.match(symbol)):
        raise ValueError(f'股票代码必须为六位沪深代码（00/30/60/68 开头）：{symbol!r}')
    start = _coerce_date(start, 'start')
    end = _coerce_date(end, 'end')
    if start and end and start > end:
        raise ValueError(f'start({start}) 晚于 end({end})')

    if symbol in INDEX_FILES:
        return _index_bars(symbol, start, end)
    cache_dir = _cache_dir()
    if not cache_dir.is_dir():
        raise ValueError(f'行情缓存目录不存在：{CACHE_DIRNAME}')

    candidates = []
    for path in sorted(cache_dir.glob(f'{symbol}-*.json')):
        name = path.name
        try:
            payload = _read_verified(name)
        except ValueError:
            continue        # skip unreadable candidates, but remember if none work
        if not isinstance(payload, dict) or payload.get('symbol') != symbol:
            continue
        rows = payload.get('rows')
        if not isinstance(rows, list) or not rows:
            continue
        # effective end derives from data, not the filename.
        candidates.append((name, payload, rows))

    if not candidates:
        raise ValueError(f'{symbol}：行情缓存中没有找到该股票的可用日线数据')

    # Rank by (last date, first date, length) -- newest effective end wins.
    ranked = sorted(candidates, key=lambda c: (c[2][-1]['date'], c[2][0]['date'], len(c[2])),
                    reverse=True)
    chosen = None
    last_reason = None
    for name, payload, rows in ranked:
        try:
            _verify_rows(symbol, rows)
        except ValueError as exc:
            last_reason = exc
            continue
        first, last = rows[0]['date'], rows[-1]['date']
        if start and start < first:
            last_reason = ValueError(f'{symbol} 缓存仅从 {first} 开始，无法覆盖 start={start}')
            continue
        if end and end > last:
            last_reason = ValueError(f'{symbol} 缓存止于 {last}，无法覆盖 end={end}')
            continue
        if start or end:
            lo = start or first
            hi = end or last
            if rows[0]['date'] > lo or rows[-1]['date'] < hi:
                last_reason = ValueError(f'{symbol} 缓存区间 {first}~{last} 不覆盖 {lo}~{hi}')
                continue
        chosen = (name, payload, rows)
        break

    if chosen is None:
        raise LabError(str(last_reason) if last_reason else f'{symbol}：没有可用缓存')

    name, payload, rows = chosen
    lo = start or rows[0]['date']
    hi = end or rows[-1]['date']
    lo_i = bisect.bisect_left([r['date'] for r in rows], lo)
    hi_i = bisect.bisect_right([r['date'] for r in rows], hi)
    window = rows[lo_i:hi_i]
    if not window:
        raise ValueError(f'{symbol} 在 {lo}~{hi} 无有效交易日（非交易日或停牌）')
    adjusted = _adjust(window)

    _SNAPSHOT['symbols'][symbol] = {
        'name': payload.get('name'),
        'cache': name,
        'first': rows[0]['date'],
        'last': rows[-1]['date'],
        'dataVersion': payload.get('dataVersion'),
        'source': payload.get('source'),
    }
    return adjusted


# --------------------------------------------------------------------------- #
# market_breadth
# --------------------------------------------------------------------------- #

def market_breadth(start=None, end=None):
    """Return breadth records from data/breadth-year.json.

    Each record: date/up/down/total/covered/excluded (plus flat/suspended when present).
    Optional inclusive date bounds. Raises ValueError on missing file / empty range.
    """
    start = _coerce_date(start, 'start')
    end = _coerce_date(end, 'end')
    if start and end and start > end:
        raise ValueError(f'start({start}) 晚于 end({end})')
    payload = _read_verified('breadth-year.json')
    records = payload.get('records') if isinstance(payload, dict) else None
    if not isinstance(records, list) or not records:
        raise ValueError('广度数据为空或格式异常')
    out = []
    previous = ''
    for rec in records:
        if not isinstance(rec, dict):
            raise ValueError('广度记录格式异常')
        day = _valid_date(rec.get('date'), '广度日期')
        if day and day <= previous:
            raise ValueError(f'广度记录日期无序：{day}')
        previous = day
        if start and day < start:
            continue
        if end and day > end:
            continue
        out.append({k: rec.get(k) for k in
                    ('date', 'up', 'down', 'flat', 'suspended', 'total', 'covered', 'excluded')})
    if not out:
        raise ValueError(f'广度数据在 {start or "..."}~{end or "..."} 无记录')
    _SNAPSHOT['asOf'] = max(_SNAPSHOT['asOf'] or '', out[-1]['date']) or None
    _SNAPSHOT['source'] = _SNAPSHOT['source'] or 'data/breadth-year.json'
    return out


def _coverage():
    if 'coverage' not in _CONFIG:
        newest = {}
        for path in sorted(_cache_dir().glob('*.json')):
            symbol = path.name[:6]
            if not SYMBOL_RE.fullmatch(symbol) or not _looks_like_cache(path.name):
                continue
            try:
                data = _read_verified(path.name)
                if not isinstance(data, dict) or data.get('symbol') != symbol:
                    continue
                rows = _verify_rows(symbol, data.get('rows'))
            except ValueError:
                continue
            entry = dict(symbol=symbol, name=data.get('name'), first=rows[0]['date'],
                         last=rows[-1]['date'], rank=data.get('rank'), amount=data.get('amount'))
            if symbol not in newest or entry['last'] > newest[symbol]['last']:
                newest[symbol] = entry
        _CONFIG['coverage'] = sorted(newest.values(), key=lambda item: (item['rank'] or 999999, item['symbol']))
    return [dict(item) for item in _CONFIG['coverage']]


def snapshot():
    """Available stocks are independent of the symbols already loaded."""
    coverage = _coverage()
    return {
        'coverage': coverage,
        'asOf': _SNAPSHOT['asOf'] or max((r['last'] for r in coverage), default=None),
        'source': _SNAPSHOT['source'],
        'symbols': dict(_SNAPSHOT['symbols']),
    }


# --------------------------------------------------------------------------- #
# output proxy
# --------------------------------------------------------------------------- #

def _account(chunk_len):
    _COLLECTED_CHARS[0] += chunk_len
    if _COLLECTED_CHARS[0] > MAX_OUTPUT_CHARS:
        raise ValueError(f'输出超过上限 {MAX_OUTPUT_CHARS} 字符，请压缩结果')


def _jsonable(value):
    """Best-effort conversion to JSON-safe primitives. Non-finite floats become None
    (they cannot be serialised as JSON); this does not invent data."""
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    return repr(value)


class _Output:
    """Proxy for lab.output. Each method buffers one entry; nothing leaves the process
    until the runner serialises the buffer."""

    def table(self, rows, title=None):
        if not isinstance(rows, (list, tuple)):
            raise ValueError('output.table 需要传入行列表')
        if len(rows) > MAX_OUTPUT_ITEMS:
            raise ValueError(f'output.table 行数超过上限 {MAX_OUTPUT_ITEMS}')
        entry = {'kind': 'table', 'title': title, 'rows': _jsonable(list(rows))}
        _account(len(json.dumps(entry, ensure_ascii=False)))
        _COLLECTED['table'].append(entry)
        return {'rows': len(rows)}

    def summary(self, text):
        return self._text('summary', text)

    def note(self, text):
        return self._text('note', text)

    def _text(self, kind, text):
        if not isinstance(text, str):
            raise ValueError(f'output.{kind} 只接受字符串')
        if len(text) > 20000:
            raise ValueError(f'output.{kind} 文本过长（>20000 字符）')
        entry = {'kind': kind, 'text': text}
        _account(len(text))
        _COLLECTED[kind].append(entry)
        return {'ok': True}

    def chart(self, series, title=None, kind='line'):
        if not isinstance(series, dict):
            raise ValueError('output.chart 需要 dict: {"x": [...], "y": [...]} 或 {"series":[{"name","x","y"}]}')
        payload = {'kind': 'chart', 'title': title, 'chartType': kind}
        if 'series' in series:
            items = series['series']
            if not isinstance(items, (list, tuple)) or len(items) > 50:
                raise ValueError('output.chart 系列数量超过上限 50')
            payload['series'] = [{'name': s.get('name'), 'x': _jsonable(s.get('x')),
                                  'y': _jsonable(s.get('y'))} for s in items]
        else:
            if 'x' not in series or 'y' not in series:
                raise ValueError('output.chart 需要 x 和 y 两个数组')
            payload['x'] = _jsonable(series['x'])
            payload['y'] = _jsonable(series['y'])
            if 'name' in series:
                payload['name'] = series['name']
        _account(len(json.dumps(payload, ensure_ascii=False)))
        _COLLECTED['chart'].append(payload)
        return {'ok': True}


output = _Output()


def collected():
    """Runner-only: return and clear the buffered output."""
    result = dict(_COLLECTED)
    _COLLECTED_CHARS[0] = 0
    for key in _COLLECTED:
        _COLLECTED[key] = []
    return result


# --------------------------------------------------------------------------- #
# Hardening: network blockade
# --------------------------------------------------------------------------- #

def _harden():
    """Disable networking for the sandboxed child. Called by lab_runner pre-import."""
    _CONFIG['harden'] = True

    def _blocked(*_a, **_kw):
        raise PermissionError('沙箱禁止网络访问')

    real_socket_class = socket.socket

    class _NoSocket(real_socket_class):
        def __init__(self, *a, **kw):
            raise PermissionError('沙箱禁止网络访问')

    # Replace ``socket.socket`` with a subclass that refuses to instantiate. Keep it a
    # subclass of the real type so ``isinstance`` probes still typecheck, but every
    # connect path dies in ``__init__`` before a file descriptor exists.
    for attr in ('socket', 'SocketType'):
        try:
            setattr(socket, attr, _NoSocket)
        except (AttributeError, TypeError):
            pass
    for attr in ('create_connection', 'socketpair', 'getaddrinfo', 'gethostbyname',
                 'gethostbyname_ex', 'gethostbyaddr', 'getfqdn', 'create_server',
                 'getnameinfo'):
        try:
            setattr(socket, attr, _blocked)
        except (AttributeError, TypeError):
            pass
    socket.__dict__['__lab_hardened__'] = True


def _is_hardened():
    return _CONFIG['harden']


def sha256_file(name):
    """Not exposed to scripts; helper for tests."""
    data = _read_verified(name)
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode('utf-8')).hexdigest()


__all__ = ['load_bars', 'market_breadth', 'output', 'snapshot', 'LabError']
