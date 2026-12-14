"""Separate cash ledger for the price-touch report. Never mutate its trades."""
from math import isfinite
from collections import deque
from decimal import Decimal, ROUND_HALF_UP

CAPITAL = Decimal(100000)
SLIP = Decimal("0.0005")
LOT = 100
UNVERIFIED_LIMIT = "无前收盘价，无法核验一字板"


def money(value):
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def commission(amount):
    return max(Decimal(5), money(amount * Decimal("0.0003")))


def buy_order(cash, price):
    shares = int(cash // (price * LOT)) * LOT
    while shares:
        amount = money(price * shares)
        fee = commission(amount)
        if amount + fee <= cash:
            return shares, amount, fee
        shares -= LOT
    return None


def exit_reference(row, config):
    stop = float(config["stopLoss"])
    kdj = config.get("entryMode") == "kdj"
    target = float("inf") if kdj else float(config["sellPrice"])
    opening = row["rawOpen"]
    if opening <= stop or opening >= target:
        return opening
    if kdj and row["signalJ"] is not None and row["signalJ"] >= config.get("jSell", 100):
        return opening
    if row["rawLow"] <= stop:
        return stop
    if row["rawHigh"] >= target:
        return target
    return None


def limit_rate(symbol, name, day):
    if symbol.startswith("688") or (symbol.startswith("30") and day >= "2020-08-24"):
        return 20
    if symbol.startswith(("4", "8", "92")):
        return 30
    return 5 if (name or "").upper().startswith(("ST", "*ST", "SST", "S*ST")) else 10


def simulate(rows, config, data) -> dict:
    target = float("inf") if config.get("entryMode") == "kdj" else float(config["sellPrice"])
    cash = CAPITAL
    fees = slippage = Decimal(0)
    trades, skips = [], []
    holding = None
    shares, cost, entry_fee = 0, Decimal(0), Decimal(0)
    wins = closed = 0
    previous = next((r["close"] for r in reversed(data["rows"])
                     if r["date"] < rows[0]["date"] and r["volume"] > 0), None)
    for row in rows:
        day = row["date"]
        if row["volume"] <= 0:
            skips.append(dict(date=day, reason="停牌或无成交量"))
            continue
        prior, previous = previous, row["rawClose"]
        rate = limit_rate(data["symbol"], data["name"], day)
        if prior is None and row["rawLow"] == row["rawHigh"]:
            skips.append(dict(date=day, reason=UNVERIFIED_LIMIT))
            continue
        if holding is None:
            reference = row["entryPrice"]
            if reference is None:
                continue
            if not float(config["stopLoss"]) < reference < target:
                skips.append(dict(date=day, reason="入场价不在止损与目标之间"))
                continue
            if not row["rawLow"] <= reference <= row["rawHigh"]:
                continue
            base = Decimal(str(reference))
            if prior and base >= money(Decimal(str(prior)) * (100 + rate) / 100):
                skips.append(dict(date=day, reason=f"触及 {rate}% 涨停假设，买入跳过"))
                continue
            price = base * (1 + SLIP)
            order = buy_order(cash, price)
            if not order:
                skips.append(dict(date=day, reason="资金不足以支付一手及佣金"))
                continue
            shares, amount, fee = order
            entry_fee = fee
            cost = amount + fee
            cash -= cost
            holding = dict(buyDate=day, buyPrice=float(price), sellDate=None,
                           sellPrice=None, shares=shares, fees=float(fee), profit=None)
            trades.append(holding)
        else:
            reference = exit_reference(row, config)
            if reference is None:
                continue
            base = Decimal(str(reference))
            if prior and base <= money(Decimal(str(prior)) * (100 - rate) / 100):
                skips.append(dict(date=day, reason=f"触及 {rate}% 跌停假设，卖出跳过"))
                continue
            price = base * (1 - SLIP)
            amount = money(price * shares)
            fee = commission(amount) + money(amount * Decimal("0.0005"))
            cash += amount - fee
            profit = amount - fee - cost
            holding.update(sellDate=day, sellPrice=float(price), profit=float(profit),
                           fees=float(entry_fee + fee))
            closed += 1
            wins += int(profit > 0)
            holding = None
        fees += fee
        slippage += base * SLIP * shares

    floating = Decimal(0)
    if holding:
        floating = money(Decimal(str(previous)) * shares) - cost
        holding["profit"] = float(floating)
    realized = cash + (cost if holding else 0) - CAPITAL
    net = realized + floating
    pct = (net / CAPITAL * 100).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    return dict(initialCapital=int(CAPITAL), netProfit=float(net),
                returnPct=float(pct), fees=float(fees),
                slippageCost=float(money(slippage)), realizedProfit=float(realized),
                unrealizedProfit=float(floating), closedTrades=closed,
                openTrades=int(holding is not None), trades=trades, skips=skips,
                winRatePct=round(wins / closed * 100, 2) if closed else None)


def ma_signals(history, rows, period):
    # Use the first in-period factor, not a future anchor. No in-period changes.
    window = deque(maxlen=period)
    for prior in history:
        if prior["date"] >= rows[0]["date"]:
            break
        if prior["volume"] > 0:
            window.append(prior["close"] * float(rows[0]["factor"]) / float(prior["factor"]))
    for row in rows:
        entry = round(sum(window) / period, 8) if len(window) == period else None
        yield dict(row, entryPrice=entry)
        if row["volume"] > 0:
            window.append(row["rawClose"])


def execution_report(data, config, rows: list, adjustments):
    if adjustments:
        return {"unavailableReason": f"{adjustments[0]['date']} 等日期涉及除权除息，无法核验现金分红、股份变动及实际成本，暂不计算净收益。"}
    last_day = None
    for bar in data["rows"]:
        if bar["date"] > config["end"]:
            continue
        if last_day and last_day >= bar["date"]:
            return {"unavailableReason": "日线日期重复或乱序，无法核验 T+1。"}
        last_day = bar["date"]
        if not isfinite(bar["volume"]) or bar["volume"] < 0:
            return {"unavailableReason": f"{last_day} 成交量无效。"}
        if bar["volume"] and (not all(isfinite(bar[k]) and bar["low"] <= bar[k] <= bar["high"]
                                      for k in ("open", "close", "high", "low")) or bar["low"] <= 0):
            return {"unavailableReason": f"{last_day} 日线价格无效。"}
    if not any(row["volume"] > 0 for row in rows):
        return {"unavailableReason": "区间内没有有量交易日。"}
    if config.get("entryMode") == "ma":
        rows = list(ma_signals(data["rows"], rows, config["maPeriod"]))
    result = simulate(rows, config, data)
    tail = rows[len(rows) * 7 // 10:]
    holdout = None
    if len(rows) >= 10 and sum(row["volume"] > 0 for row in tail) >= 2:
        independent = simulate(tail, config, data)
        holdout = dict(start=tail[0]["date"], end=tail[-1]["date"],
                       **{key: independent[key] for key in ("netProfit", "returnPct", "closedTrades")})
    result.update(outOfSample=holdout, methodology=[
        "按日线时间顺序切分，后 30%（向上取整）独立以 10 万元空仓起步，仅沿用历史指标预热；非滚动验证，未重新调参。全段不足 10 根或尾段不足两个有量日时不展示。",
        "历史复权价仅用于指标预热，按原始行情模拟成交；区间内复权因子变化时不报告净收益。",
        "无量不成交，按前收估算涨停不买、跌停不卖，未成交次日重判。主板 10%（ST 标记按 5%）、科创及 2020-08-24 起创业板 20%、北交 30%；未还原历史风险标记、上市特例、盘口排队及缺失日线。",
        "固定价及 MA 在日内触及信号价时模拟成交，MA 仅用此前有量收盘；KDJ 以前一有量交易日 J 值在开盘执行。",
        "10 万元连续资金，每次按可用现金买入 100 股的整数倍；T+1，卖出当日不再买入。",
        "双边滑点各 5bp 已含在成交价，双边佣金各 3bp（每笔最低 5 元），卖出另收 5bp 印花税；金额逐项四舍五入至分。",
        "跳空越过止损或目标按开盘价，盘中同时触及时止损优先。净胜率只计平仓净盈利笔数占比；持仓按最后有量日收盘估值，不预扣卖出费用。",
    ])
    return result