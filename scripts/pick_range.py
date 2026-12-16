"""Range pool v2, rolling 113 sessions. No external price snapshots required."""
from math import exp, expm1, log

from pick_base import positive, signal


def quantile(values, fraction):
    ordered = sorted(values)
    pos = (len(values) - 1) * fraction
    i = int(pos)
    return ordered[i] + (pos - i) * (ordered[i+1] - ordered[i])


def channel(values):
    lo, hi = quantile(values, .1), quantile(values, .9)
    if not .15 - 1e-12 <= hi / lo - 1 <= .40 + 1e-12:
        return
    armed, cycles = False, 0
    for price in values:
        position = (price - lo) / (hi - lo)
        if position <= .25:
            armed = True
        elif armed and position >= .75:
            armed = False
            cycles += 1
    if cycles >= 3:
        return hi, cycles, position


def range_pick(bars, benchmark, cap):
    if cap < 50 or len(bars) < 113 or not benchmark or len(benchmark) < 113:
        return
    index = [b.get("close") for b in benchmark[-113:]]
    if not all(positive(v) for v in index):
        return
    prices = [b["close"] for b in bars[-113:]]
    gain = prices[-1] / prices[0] - 1
    excess = gain - (index[-1] / index[0] - 1)
    if excess <= 0 or min(prices[-10:]) < min(prices[-30:-10]):
        return
    # Centred OLS on log closes, rescaled to a full-window slope.
    x = range(-56, 57)
    slope = 112 * sum(i * log(p) for i, p in zip(x, prices)) / sum(i*i for i in x)
    trend = expm1(slope)
    floors = [quantile(part, .1) for part in (prices[:38], prices[38:76], prices[76:])]
    match = None
    if (gain > 0 and excess >= .15 and 0 < trend <= .45 and floors[-1] > floors[0]
            and min(floors[1]/floors[0], floors[2]/floors[1]) >= .92):
        match = channel([p / exp(slope * (i/112 - 1)) for i, p in enumerate(prices)])
        kind = "震荡上行"
    if not match and abs(trend) <= .08 and max(floors) / min(floors) <= 1.10:
        match = channel(prices)
        kind = "水平箱体"
    # Apply v2 only after choosing the original pool group (up takes priority).
    if match:
        target, cycles, pos = match
        if 0 <= pos <= .35 + 1e-12:
            return signal("range", "range-2", bars[-1], min(b["low"] for b in bars[-30:]), target,
                          f"{kind}往返{cycles}次，位置{pos:.2%}，30日低点防守，参考通道上沿",
                          [("位置≤25%", pos <= .25), ("往返≥4次", cycles >= 4)])