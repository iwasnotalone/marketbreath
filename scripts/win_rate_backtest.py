"""Price-touch outcomes with a fixed 100,000 CNY stake per trade and no costs."""

import math
from collections import deque

from win_execution import execution_report
from win_optimization import optimization_report


def win_rate_backtest(data, config):
    # 1. 校验买入方式、指标参数和价格边界。
    kdj_entry = config.get("entryMode") == "kdj"
    j_buy, j_sell = config.get("jBuy", 0), config.get("jSell", 100)
    if kdj_entry and (
        not all(
            isinstance(v, (int, float))
            and not isinstance(v, bool)
            and math.isfinite(v)
            and -100 <= v <= 200
            for v in (j_buy, j_sell)
        )
        or j_buy >= j_sell
    ):
        raise ValueError("J 值阈值应在 -100 至 200 之间，买入阈值必须小于卖出阈值")
    ma_entry = config.get("entryMode", "fixed") == "ma"
    period = config.get("maPeriod") if ma_entry else 2
    if ma_entry and (
        not isinstance(period, int)
        or isinstance(period, bool)
        or not 2 <= period <= 250
    ):
        raise ValueError("均线周期必须为 2—250 个交易日")
    target, stop = (math.inf if kdj_entry else float(config["sellPrice"])), float(
        config["stopLoss"]
    )
    buy = None if ma_entry or kdj_entry else float(config["buyPrice"])
    if not 0 < stop < target or (
        not ma_entry and not kdj_entry and not stop < buy < target
    ):
        raise ValueError("价格应满足：止损价 < 买入价 < 卖出价")

    # 2. 选择回测区间，确定复权基准并记录除权日期。
    all_rows = data["rows"]
    rows = [r for r in all_rows if config["start"] <= r["date"] <= config["end"]]
    if not rows:
        raise ValueError("该区间没有可用的交易日数据")
    anchor = float(rows[-1]["factor"])
    if not math.isfinite(anchor) or anchor <= 0:
        raise ValueError("回测结束日复权因子无效，无法统一价格口径")
    previous, adjustments = None, []
    for row in all_rows:
        if row["date"] > config["end"]:
            break
        if (
            row["date"] >= config["start"]
            and previous
            and row["factor"] != previous["factor"]
        ):
            adjustments.append(
                {
                    "date": row["date"],
                    "previousFactor": previous["factor"],
                    "factor": row["factor"],
                }
            )
        previous = row

    # 3. 统一历史价格口径，使用区间前数据预热均线和 KDJ。
    normalized = []
    previous_closes = deque(maxlen=period)
    kdj_window = deque(maxlen=9)
    k, d, previous_j, previous_signal_date = 50.0, 50.0, None, None
    for row in all_rows:
        if row["date"] > config["end"]:
            break
        factor = float(row["factor"])
        if not math.isfinite(factor) or factor <= 0:
            raise ValueError("历史复权因子无效，无法统一价格口径")
        ratio = anchor / factor
        adjusted = {**row}
        for key in ("open", "high", "low", "close"):
            adjusted["raw" + key.title()] = row[key]
            adjusted[key] = round(row[key] * ratio, 8)
        adjusted["entryPrice"] = (
            round(sum(previous_closes) / period, 8)
            if ma_entry and len(previous_closes) == period
            else (None if ma_entry else buy)
        )
        if kdj_entry:
            adjusted["signalJ"], adjusted["signalDate"] = (
                previous_j,
                previous_signal_date,
            )
            adjusted["j"] = None
            if row["volume"] > 0:
                kdj_window.append(adjusted)
                if len(kdj_window) == 9:
                    high, low = max(r["high"] for r in kdj_window), min(
                        r["low"] for r in kdj_window
                    )
                    rsv = (
                        (adjusted["close"] - low) / (high - low) * 100
                        if high > low
                        else 50.0
                    )
                    k = (2 * k + rsv) / 3
                    d = (2 * d + k) / 3
                    previous_j, previous_signal_date = 3 * k - 2 * d, row["date"]
                    adjusted["j"] = round(previous_j, 6)
            adjusted["entryPrice"] = (
                adjusted["open"]
                if adjusted["signalJ"] is not None and adjusted["signalJ"] <= j_buy
                else None
            )
        previous_closes.append(adjusted["close"])
        if row["date"] >= config["start"]:
            normalized.append(adjusted)
    rows = normalized
    if kdj_entry and not any(r["signalJ"] is not None for r in rows):
        raise ValueError("没有足够的历史日线计算 KDJ(9,3,3)，请延后开始日期")
    if ma_entry and not any(r["entryPrice"] is not None for r in rows):
        raise ValueError(
            f"没有足够的历史日线计算 MA{period}，请延后开始日期或缩短均线周期"
        )

    # 4. 逐日模拟交易：空仓检查买入，持仓检查卖出和止损。
    insufficient_days, outside_days = 0, 0
    trades, holding = [], None
    for row in rows:
        if row["volume"] <= 0:
            continue
        if holding is None:
            entry = row["entryPrice"]
            if entry is None:
                insufficient_days += 1
            elif not stop < entry < target:
                outside_days += 1
            elif row["low"] <= entry <= row["high"]:
                holding = {"buyDate": row["date"], "buyPrice": entry}
                if kdj_entry:
                    holding.update(
                        buySignalDate=row["signalDate"], buyJ=round(row["signalJ"], 6)
                    )
            # A shares are T+1: entry-day high/low cannot settle a new position.
            continue
        outcome, reason, exit_price = None, None, None
        if row["open"] <= stop:
            outcome, reason, exit_price = (
                "loss",
                "开盘达到止损价",
                row["open"] if kdj_entry else stop,
            )
        elif kdj_entry and row["signalJ"] is not None and row["signalJ"] >= j_sell:
            exit_price = row["open"]
            outcome, reason = (
                "win" if exit_price > holding["buyPrice"] else "loss"
            ), "前一交易日 J 值达到卖出阈值，开盘卖出"
        elif row["open"] >= target:
            outcome, reason, exit_price = "win", "开盘达到卖出价", target
        elif row["low"] <= stop:
            outcome, reason, exit_price = (
                "loss",
                (
                    "同日触及卖出价和止损价，按止损计失败"
                    if row["high"] >= target
                    else "触及止损价"
                ),
                stop,
            )
        elif row["high"] >= target:
            outcome, reason, exit_price = "win", "触及卖出价", target
        if outcome:
            trades.append(
                {
                    **holding,
                    "exitDate": row["date"],
                    "exitPrice": exit_price,
                    "outcome": outcome,
                    "reason": reason,
                }
            )
            if kdj_entry:
                trades[-1].update(
                    exitSignalDate=row["signalDate"],
                    exitJ=(
                        round(row["signalJ"], 6) if row["signalJ"] is not None else None
                    ),
                    exitTrigger="j" if "J 值" in reason else "stop",
                )
            holding = None
            # Re-entry is permitted from the next trading day, never on the exit day.

    # 5. 保留期末未平仓交易，按固定本金计算每笔盈亏。
    if holding:
        trades.append(
            {
                **holding,
                "exitDate": None,
                "exitPrice": None,
                "outcome": "open",
                "reason": (
                    "期末尚未执行卖出信号或止损"
                    if kdj_entry
                    else "期末未触及卖出价或止损价"
                ),
            }
        )
    stake = 100000
    for trade in trades:
        valuation = (
            trade["exitPrice"] if trade["exitPrice"] is not None else rows[-1]["close"]
        )
        trade["valuationPrice"] = valuation
        trade["invested"] = stake
        trade["returnPct"] = round((valuation / trade["buyPrice"] - 1) * 100, 4)
        trade["profit"] = round(stake * (valuation / trade["buyPrice"] - 1), 2)

    # 6. 汇总已实现盈亏、浮动盈亏与胜率。
    realized = round(sum(t["profit"] for t in trades if t["outcome"] != "open"), 2)
    unrealized = round(sum(t["profit"] for t in trades if t["outcome"] == "open"), 2)
    wins = sum(t["outcome"] == "win" for t in trades)
    losses = sum(t["outcome"] == "loss" for t in trades)
    closed = wins + losses

    # 7. 返回统计指标、交易明细、行情证据和统计口径。
    execution = execution_report(data, config, rows, adjustments)
    try:
        optimization = optimization_report(data, config, rows, execution)
    except Exception:
        # Optional analysis must never discard the original report.
        optimization = {"unavailableReason": "参数试算失败，无法核验候选结果。"}
    return {
        "type": "winrate",
        "execution": execution,
        "optimization": optimization,
        "symbol": data["symbol"],
        "name": data["name"],
        "source": data["source"],
        "dataVersion": data["dataVersion"],
        "engineVersion": "price-winrate-1.3.0" if kdj_entry else "price-winrate-1.2.0",
        "config": config,
        "entryDiagnostics": {
            "insufficientDays": insufficient_days,
            "outsidePriceDays": outside_days,
        },
        "priceBasis": "历史价格统一复权至回测结束日，指标及交易价格均按该口径计算",
        "adjustments": adjustments,
        "metrics": {
            "wins": wins,
            "losses": losses,
            "openTrades": int(holding is not None),
            "closedTrades": closed,
            "winRatePct": round(wins / closed * 100, 2) if closed else None,
            "tradingDays": len(rows),
            "stake": stake,
            "realizedProfit": realized,
            "unrealizedProfit": unrealized,
            "totalProfit": round(realized + unrealized, 2),
            "returnPct": round((realized + unrealized) / stake * 100, 4),
        },
        "trades": trades,
        "period": {"first": rows[0]["date"], "last": rows[-1]["date"]},
        "marketData": {
            "source": data["source"],
            "dataVersion": data["dataVersion"],
            "collectedAt": data.get("collectedAt"),
            "requestedStart": config["start"],
            "requestedEnd": config["end"],
            "priceBasis": "复权至回测结束日",
            "anchorDate": rows[-1]["date"],
            "anchorFactor": anchor,
            "adjustments": adjustments,
            "rows": [
                {
                    key: r[key]
                    for key in (
                        "date",
                        "open",
                        "high",
                        "low",
                        "close",
                        "volume",
                        "rawOpen",
                        "rawHigh",
                        "rawLow",
                        "rawClose",
                        "entryPrice",
                    )
                    + (("j", "signalJ", "signalDate") if kdj_entry else ())
                }
                for r in rows
            ],
        },
        "methodology": (
            [
                "日线最高价与最低价覆盖买入价时记为买入；持有期间不重复买入，退出后下一交易日起可再次入场。",
                (
                    f"买入方式：MA{period}，使用前一交易日及之前 {period} 根日线收盘价的均值作为当日买入价；年线为 MA250。均线价不在止损价与卖出价之间时跳过入场。"
                    if ma_entry
                    else "买入方式：固定价格。"
                ),
                "历史开高低收统一换算为回测结束日的复权价格：原始价格 ÷ 当日因子 × 结束日因子；不删除除权除息交易日，不单独叠加分红现金，避免重复计算。",
                "按 A 股 T+1，买入当天不判定卖出或止损。",
                "达到卖出价算成功，触及止损价算失败。若开盘已触及边界，按开盘先后判定；否则同日两者都触及按止损优先。",
                "胜率 = 成功次数 ÷（成功次数 + 失败次数）。未结束交易不计入胜率，没有结束交易时不显示百分比。",
                "每笔固定投入 100000 元、全仓，不做复利，不计佣金、税费和滑点；按价格比例计算收益，不做整手取整。",
                "累计收益率 =（已实现盈亏 + 期末浮动盈亏）÷ 100000 元。未结束持仓按期末收盘价估值，不计入胜率。",
                "这是固定价位触达统计，不模拟实际成交能力或资金耗尽。",
            ]
            if not kdj_entry
            else [
                f"KDJ(9,3,3)：9 个交易日高低价计算 RSV，K、D 从 50 开始递推，J=3K−2D。J ≤ {j_buy} 买入，J ≥ {j_sell} 卖出；J 可低于 0 或高于 100。",
                "前一交易日收盘确认信号，下一可交易日开盘成交；不使用当日尚未形成的 J 值。使用区间之前的行情预热指标。",
                "持有期间不重复买入；A 股 T+1，买入当日不卖出；卖出当天不再次买入。开盘价不高于止损价时跳过入场。",
                "开盘已跌破止损价按开盘价止损；否则优先执行已确认的 J 值开盘卖出，之后才检查盘中价格止损。",
                "J 值卖出按实际盈亏判定：盈利为成功，亏损或持平为失败；价格止损计失败。胜率=成功÷已结束交易，未结束交易不计入胜率。",
                "每笔固定 100000 元、全仓、不复利、不计交易成本；累计收益率=（已实现盈亏+期末浮动盈亏）÷100000 元。",
                "历史价格统一复权至回测结束日；模拟日线信号与价格成交，不保证实际成交能力。",
            ]
        ),
    }
