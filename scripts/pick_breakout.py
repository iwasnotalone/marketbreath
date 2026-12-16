"""First pullback V2.6.1: emit only today's formal confirmation, never watch states."""
from statistics import median
from typing import NamedTuple

from pick_base import signal


class Setup(NamedTuple):
    start: int
    burst: int
    support: float
    top: float
    peak_volume: float
    multiple: float


def startup(bars, prices, i, earliest):
    def averages(k):
        return (sum(prices[k-9:k+1]) / 10, sum(prices[k-19:k+1]) / 20)

    today = bars[i]
    top = prices[i]
    if top <= today["open"]:
        return
    fast, slow = averages(i)
    if not max(fast, slow) < top <= slow * 1.20:
        return
    for j in (i-1, i):
        if j < earliest:
            continue
        first, prev = bars[j], prices[j-1]
        if prev >= min(averages(j-1)) or prices[j] <= first["open"]:
            continue
        if j < i and (prices[j] < prev * 1.05 or top <= prices[j] or prices[j] > max(averages(j))):
            continue
        leg = bars[j:i+1]
        prior = sum(b["volume"] for b in bars[j-5:j]) / 5
        multiple = sum(b["volume"] for b in leg) / len(leg) / prior
        if top < prev * 1.07 or multiple < 1.2 or min(b["amount"] for b in leg) < 5e8:
            continue
        # A broken two-day setup must not be re-based on the second candle.
        if today["low"] < first["low"]:
            return
        return Setup(j, i, first["low"], top, max(b["volume"] for b in leg), multiple)


def confirmation(bars, prices, setup):
    """V2.6 filters are applied after the baseline event ends, not to its state transitions."""
    t, p = bars[-1], bars[-2]
    if setup.start < 60 or (t["close"] - t["low"]) < .5 * (t["high"] - t["low"]):
        return
    if p["open"] > p["close"] and (t["close"] - p["close"]) / (p["open"] - p["close"]) + 1e-9 < .5:
        return
    ma60 = sum(prices[-60:]) / 60
    if prices[-1] < ma60 and ma60 < sum(prices[-65:-5]) / 60:
        return
    for b in bars[setup.burst+1:setup.burst+4]:
        span = b["high"] - b["low"]
        if (b["high"] >= setup.top and b["volume"] >= setup.peak_volume * 1.2 and span
                and abs(b["open"] - b["close"]) / span < .30
                and (b["high"] - max(b["open"], b["close"])) / span > .30):
            return
    history = bars[setup.start-60:setup.start]
    dense = sum(b["volume"] for b in history
                if abs((b["high"] + b["low"] + b["close"]) / 3 / setup.top - 1) <= .05)
    if dense / sum(b["volume"] for b in history) >= .20:
        return
    lows = [b["low"] for b in history]
    pivots = []
    for i in range(2, len(lows)-2):
        if (abs(lows[i] / setup.support - 1) <= .03 and lows[i] == min(lows[i-2:i+3])
                and (not pivots or i - pivots[-1] >= 5)):
            pivots.append(i)
    rising = len(pivots) >= 2 and lows[pivots[-1]] > lows[pivots[-2]]
    kind = "两日突破" if setup.start < setup.burst else "单日突破"
    return signal("pullback", "2.6.1", t, setup.support, setup.top,
                  f"{kind}后缩量深踩企稳，{bars[setup.start]['date']}首阳低点防守，参考突破收盘",
                  [("前两支撑低点抬升", rising), ("启动量比≥1.5", setup.multiple >= 1.5)])


def pullback(bars):
    if len(bars) < 85:
        return
    # Match the original 113-session scan and 85-session minimum warmup.
    bars = bars[-113:]
    prices = [b["close"] for b in bars]
    active = None
    earliest = 20
    for i in range(20, len(bars)):
        if active is None:
            active = startup(bars, prices, i, earliest)
            downs = []
            touch = None
            continue
        t, p = bars[i], bars[i-1]
        if prices[i] < prices[i-1]:
            downs.append(t["volume"])
        broken = t["low"] < active.support or (downs and max(downs) >= active.peak_volume)
        confirmed = False
        if not broken and len(downs) >= 2 and median(downs[1:]) < downs[0]:
            if (active.top - t["low"]) / (active.top - active.support) >= .65 - 1e-10:
                touch = i
            confirmed = (touch is not None and i-touch <= 3 and prices[i] > max(prices[i-1], t["open"])
                         and t["low"] >= p["low"] and 1 - active.support / prices[i] <= .03 + 1e-10)
        if confirmed and i == len(bars)-1:
            return confirmation(bars, prices, active)
        if broken or confirmed or i - active.burst >= 15:
            active = None
            earliest = i + 1
