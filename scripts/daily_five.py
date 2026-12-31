"""Five handbook screens on a feed-filtered stock. sortKey is descending."""
from math import fsum

from pick_base import positive, signal, valid


def _pick(strategy, bar, stop, target, reason, score, *order):
    result = signal(strategy, "five-1", bar, stop, target, reason, [])
    result.update(score=score, reason=reason, reasons=[reason], sortKey=list(order) or [score])
    return result


def _pullback(bars):
    if len(bars) < 25:
        return
    today = bars[-1]
    price = today["close"]
    for age in range(1, min(15, len(bars)-20)+1):
        i = len(bars)-1-age
        b = bars[i]
        close, low, high = b["close"], b["low"], b["high"]
        gain = round(close / bars[i-1]["close"] - 1, 10)
        if gain < .07 or close <= b["open"] or b["amount"] < 5e8:
            continue
        volume = fsum(x["volume"] for x in bars[i-5:i])/5
        ma = fsum(x["close"] for x in bars[i-19:i+1])/20
        if b["volume"] < volume*1.2 or close > ma*1.2:
            continue
        if age > 10 and gain < .15:
            return
        if not low <= price <= low*1.06:
            continue
        give = (close-price)/(close-b["open"])
        position = (high-price)/(high-low)
        rr = round((high-price)/(price-low), 2) if price > low else 0
        score = 55*min(1, max(0, give)) + 30*max(0, position) + 5*min(3, max(0, rr))
        reason = (f"{b['date']} 大阳涨{gain:.2%}，量比{b['volume']/volume:.2f}，"
                  f"回踩第{age}日，距大阳低点{price/low-1:.2%}")
        return _pick("pullback", today, low, high, reason, round(score, 1),
                     round(score, 1), today["amount"])


def _kline(bars, cap):
    if len(bars) < 11:
        return
    loose = strict = inside = body = 0
    stop = None
    for y, t in zip(bars[-11:-1], bars[-10:]):
        reversal = y["close"] < y["open"] and t["close"] > t["open"]
        outside = reversal and t["high"] >= y["high"] and t["low"] <= y["low"]
        engulf = reversal and t["close"] >= y["open"] and t["open"] <= y["close"]
        within = t["high"] <= y["high"] and t["low"] >= y["low"]
        a, b = sorted((y["open"], y["close"]))
        c, d = sorted((t["open"], t["close"]))
        smaller = a <= c <= d <= b and (a < c or d < b)
        loose += outside
        strict += engulf
        inside += within
        body += smaller
        if outside or engulf or within or smaller:
            stop = t["low"]
    total = loose + inside
    if loose >= 2 and total >= 4:
        reason = f"近10日高低点反包{loose}次、母子线{inside}次，实体反包{strict}次、母子线{body}次"
        return _pick("kline", bars[-1], stop, max(b["high"] for b in bars[-11:-1]),
                     reason, loose, loose, strict, total, cap)


def _flow(bars, rank, flow):
    if len(bars) < 2 or type(rank) is not int or not 1 <= rank <= 100 or not positive(flow):
        return
    y, t = bars[-2:]
    if not t["open"] < y["close"] < y["open"] < t["close"]:
        return
    pos = (t["close"]-t["low"])/(t["high"]-t["low"])
    if round(pos, 10) >= .6:
        reason = f"低开反包，收盘位置{pos:.1%}，主力净流入{flow/1e8:.2f}亿，全市场第{rank}名"
        return _pick("engulf_flow", t, min(y["low"], t["low"]), None, reason, flow/1e8, flow)


def _kdj(bars, prices):
    if len(bars) < 60:
        return
    price = prices[-1]
    low = min(b["low"] for b in bars[-20:])
    distance = round(price/low-1, 10)
    drawdown = round(price/max(b["high"] for b in bars[-60:])-1, 10)
    if distance > .15 or drawdown < -.35:
        return
    ma = fsum(prices[-20:])/20
    slope = round(ma/(fsum(prices[-30:-10])/20)-1, 10)
    flat = abs(slope) < .015 and abs(round(price/ma-1, 10)) < .04
    if not flat and not (slope <= -.015 and price < ma and distance <= .04):
        return
    k = d = 50
    for i in range(8, len(bars)):
        window = bars[i-8:i+1]
        hi = max(b["high"] for b in window)
        lo = min(b["low"] for b in window)
        rsv = 100*(prices[i]-lo)/(hi-lo) if hi > lo else 50
        previous = k <= d
        k = (2*k+rsv)/3
        d = (2*d+k)/3
    j = 3*k-2*d
    if previous and k > d and min(k, j) < 30:
        regime = "横盘" if flat else "下跌贴前低"
        reason = (f"{regime}超卖金叉，K {k:.1f}、D {d:.1f}、J {j:.1f}，"
                  f"距20日低点{distance:.1%}，距60日高点{drawdown:.1%}")
        return _pick("kdj", bars[-1], low, fsum(prices[-10:])/10, reason,
                     int(flat), int(flat), -distance)


def _trend(bars, prices):
    if len(bars) < 40:
        return
    price = prices[-1]
    ma = fsum(prices[-20:])/20
    gain = round(price/prices[-21]-1, 10)
    if gain < .15 or price <= ma or ma <= fsum(prices[-40:-20])/20:
        return
    changes = [round(b/a-1, 10) for a, b in zip(prices[-21:-1], prices[-20:])]
    up = sum(x > 0 for x in changes)/20
    worst = min(changes)
    dist = round(price/max(b["high"] for b in bars[-20:])-1, 10)
    if up < .6 or worst < -.07 or dist < -.06:
        return
    score = 8 + (up >= .7) + 2*(worst >= -.06) + (worst >= -.04) + (dist >= -.05)
    reason = (f"20日涨{gain:.1%}，上涨日占{up:.0%}，最弱单日{worst:.1%}，"
              f"距20日高点{dist:.1%}，站上上行MA20")
    return _pick("trend", bars[-1], fsum(prices[-10:])/10, None, reason, score)


def evaluate(row):
    bars = row["bars"]
    if not bars or not valid(bars):
        return []
    prices = [b["close"] for b in bars]
    picks = (_pullback(bars), _kline(bars, row["cap"]),
             _flow(bars, row.get("flowRank"), row.get("flow")),
             _kdj(bars, prices), _trend(bars, prices))
    return [dict(p, code=row["code"], name=row["name"]) for p in picks if p]
