"""Daily research signals. Points describe rule fit, not return probabilities."""
from datetime import date
from math import isfinite


def positive(value):
    return isinstance(value, (int, float)) and isfinite(value) and value > 0


def valid(bars):
    previous = ""
    fields = ("open", "high", "low", "close", "volume", "amount")
    for b in bars:
        try:
            date.fromisoformat(b.get("date"))
        except (TypeError, ValueError):
            return False
        if b["date"] <= previous or not all(positive(b.get(k)) for k in fields):
            return False
        if not b["low"] <= min(b["open"], b["close"]) <= max(b["open"], b["close"]) <= b["high"]:
            return False
        previous = b["date"]
    return True


def signal(strategy, version, bar, stop, target, description, bonuses):
    price = bar["close"]
    stop = stop if stop < price else None
    target = target if target is not None and target > price else None
    rr = (target - price) / (price - stop) if target and stop else None
    score = 60
    reasons = [description + "，满足规则 +60（非预测）"]
    for label, hit in bonuses:
        points = 20 if hit else 0
        score += points
        reasons.append(f"{label} +{points}")
    if rr is not None:
        reasons.append("交易分按结构盈亏比每倍25分，最高100分")
    return dict(strategy=strategy, version=version, price=price, amount=bar["amount"],
                score=score, tradeScore=round(min(100, 25 * rr), 2) if rr is not None else None,
                stop=stop, target=target, rr=round(rr, 4) if rr is not None else None,
                reasons=reasons)


def trend(bars):
    if len(bars) < 61:
        return
    prices = [b["close"] for b in bars]
    price = prices[-1]
    periods = (10, 20, 60)
    fast, mid, slow = (sum(prices[-n:]) / n for n in periods)
    if fast > mid > slow and price >= slow and all(price > prices[-n-1] for n in periods):
        return signal("trend", "readme-1", bars[-1], min(b["low"] for b in bars[-10:]),
                      max(b["high"] for b in bars[-61:-1]),
                      "MA10>20>60 且均向上，近10日低点防守，参考此前60日高点",
                      [("收在MA10上方", price > fast), ("十日均线领先二十日线≥2%", fast >= mid * 1.02)])

def engulf(bars):
    if len(bars) < 23:
        return
    bars = bars[-23:]
    y, t = bars[-2:]
    if not 2e8 <= t["amount"] <= 1.25 * y["amount"]:
        return

    def cents(b, field):
        return round(b[field] * 100)

    opening, price = cents(t, "open"), cents(t, "close")
    yo, yc = cents(y, "open"), cents(y, "close")
    if not (opening < min(yo, yc) and max(yo, yc) < price <= cents(y, "high")
            and 100 * price <= 103 * min(opening, yc)):
        return
    j = max(range(10, 22), key=lambda i: cents(bars[i], "high"))
    top = cents(bars[j], "high")
    start = min(cents(b, "low") for b in bars[j-10:j])
    low = min(cents(b, "low") for b in bars[j+1:])
    if (22-j >= 4 and 100 * top >= 112 * start and low > start
            and 100 * top >= 105 * price and 2 * price <= top + low):
        return signal("engulf", "small-1.0", t, low / 100, top / 100,
                      f"前高后调整{22-j}日，下半区小阳反包，回调低点防守，参考前高",
                      [("成交额超5亿", t["amount"] > 5e8), ("成交额未放大", t["amount"] <= y["amount"])])


def engulf_yesterday(bars):
    """实时反包昨日：bars[-1] 为今日实时 bar，bars[-2] 为昨日收盘 bar。

    实时 bar 只用于本次快照，不写成收盘历史；止损/目标的下限与上限由 signal()
    统一裁剪为低于/高于现价，否则记 None。
    """
    if len(bars) < 11:
        return
    y, t = bars[-2], bars[-1]
    if not (y["close"] < y["open"]          # 昨日阴线
            and t["close"] > t["open"]       # 今日阳线
            and t["open"] <= y["close"]      # 今日开盘不高于昨收
            and t["close"] >= y["open"]      # 今日收盘收复昨日开盘
            and t["close"] > y["high"]       # 今日收盘站上昨日最高价
            and t["amount"] >= 2e8):         # 今日累计成交额不低于2亿元
        return
    stop = min(y["low"], t["low"])
    target = max(b["high"] for b in bars[-11:-1])  # 此前约10日最高价
    return signal("engulf", "engulf-yesterday-1.0", t, stop, target,
                  "实时反包昨日：今日阳线收复昨日阴线实体并站上昨日最高价",
                  [("今日成交额超5亿", t["amount"] > 5e8),
                   ("今日实体吞没昨日阴线实体",
                    t["close"] - t["open"] >= y["open"] - y["close"])])
