"""Evaluate all matching strategies as of the final bar, without ranking cutoffs."""
from unicodedata import normalize

from pick_base import engulf, engulf_yesterday, positive, trend, valid
from pick_range import range_pick
from pick_breakout import pullback


def _window(code, name, cap, bars, benchmark):
    """Shared universe/ST/cap/continuity validation; aligned bars or []."""
    if (not isinstance(code, str) or len(code) != 6 or not code.isascii() or not code.isdigit()
            or not code.startswith(("00", "30", "60")) or not name
            or "ST" in "".join(normalize("NFKC", name).upper().split())
            or not positive(cap) or cap <= 10 or not bars):
        return []
    if benchmark:
        # A suspension breaks the rolling window; never bridge it with older bars.
        size = 0
        for b, index in zip(reversed(bars), reversed(benchmark)):
            if b.get("date") != index.get("date"):
                break
            size += 1
        if not size:
            return []
        bars = bars[-size:]
    if not valid(bars):
        return []
    return bars


def evaluate(code, name, cap, bars, benchmark):
    bars = _window(code, name, cap, bars, benchmark)
    if not bars:
        return []
    matches = [trend(bars), engulf(bars), pullback(bars), range_pick(bars, benchmark, cap)]
    return [dict(p, code=code, name=name) for p in matches if p]


def evaluate_now(code, name, cap, bars, benchmark):
    """实时模式只返回反包昨日信号，其余策略与历史口径保持不变。"""
    bars = _window(code, name, cap, bars, benchmark)
    if not bars:
        return []
    pick = engulf_yesterday(bars)
    return [dict(pick, code=code, name=name)] if pick else []
