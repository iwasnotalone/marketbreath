"""Bounded chronological search over the existing net execution ledger."""
from itertools import product
from math import isfinite

from win_execution import UNVERIFIED_LIMIT, ma_signals, simulate


def prices(value):
    return dict.fromkeys((value, round(value * .98, 2), round(value * 1.02, 2)))


def grid(config):
    mode = config.get('entryMode', 'fixed')
    stop = float(config['stopLoss'])
    if mode == 'kdj':
        buy, sell = config.get('jBuy', 0), config.get('jSell', 100)
        for x, y in product((buy, buy - 5, buy + 5), (sell, sell - 5, sell + 5)):
            if -100 <= x < y <= 200:
                yield f'J≤{x} / J≥{y}', dict(jBuy=x, jSell=y, stopLoss=stop)
    elif mode == 'ma':
        period = config['maPeriod']
        for p, target in product((period, period - 1, period + 1), prices(float(config['sellPrice']))):
            if 2 <= p <= 250 and stop < target:
                yield f'MA{p} / 卖{target}', dict(maPeriod=p, sellPrice=target, stopLoss=stop)
    elif mode == 'fixed':
        for entry, target in product(prices(float(config['buyPrice'])), prices(float(config['sellPrice']))):
            if stop < entry < target:
                yield f'买{entry} / 卖{target}', dict(buyPrice=entry, sellPrice=target, stopLoss=stop)


def evaluate(data, rows, mode, params):
    if mode == 'ma':
        signals = list(ma_signals(data['rows'], rows, params['maPeriod']))
    elif mode == 'kdj':
        # P0 has rejected factor changes; signalJ uses only earlier bars.
        signals = [dict(r, entryPrice=r['open'] if r['signalJ'] is not None
                        and r['signalJ'] <= params['jBuy'] else None) for r in rows]
    else:
        signals = [dict(r, entryPrice=params['buyPrice']) for r in rows]
    return simulate(signals, dict(params, entryMode=mode), data)


def optimization_report(data, config, rows, execution):
    if 'unavailableReason' in execution:
        return {'unavailableReason': execution['unavailableReason']}
    if any(skip['reason'] == UNVERIFIED_LIMIT for skip in execution['skips']):
        return {'unavailableReason': UNVERIFIED_LIMIT}
    split = len(rows) * 7 // 10
    train, test = rows[:split], rows[split:]
    if not execution['outOfSample'] or sum(r['volume'] > 0 for r in train) < 2:
        return {'unavailableReason': '样本不足：至少需要 10 根日线，训练和验证段各至少两个有量日。'}

    mode = config.get('entryMode', 'fixed')
    history = [r for r in data['rows'] if r['date'] <= train[-1]['date']]
    training_data = dict(data, rows=history)
    available = sum(r['volume'] > 0 for r in history)
    candidates = []
    for label, params in grid(config):
        if not all(isfinite(x) for x in params.values()):
            return {'unavailableReason': '参数不是有限数，无法核验。'}
        lookback = 9 if mode == 'kdj' else params.get('maPeriod', 0)
        if available <= lookback:
            if not candidates:
                return {'unavailableReason': '训练样本不足以预热基准指标。'}
            continue
        net = evaluate(training_data, train, mode, params)
        candidates.append(dict(label=label if candidates else '基准 · ' + label, params=params,
                               trainReturnPct=net['returnPct'], trainTrades=net['closedTrades'],
                               trainWinRatePct=net['winRatePct']))
    if len(candidates) < 2:
        return {'unavailableReason': '有效参数组合不足，无法比较。'}
    candidates.sort(key=lambda c: -c['trainReturnPct'])
    winner = evaluate(data, test, mode, candidates[0]['params'])
    return dict(trainStart=train[0]['date'], trainEnd=train[-1]['date'],
                testStart=test[0]['date'], testEnd=test[-1]['date'], candidates=candidates,
                validation={k: winner[k] for k in ('returnPct', 'closedTrades', 'winRatePct')},
                methodology=[
                    '止损不变；固定买卖价、MA 卖价上下浮动 2%（取至分），MA 周期 ±1，J 买卖阈值 ±5；含基准最多 9 组。',
                    '仅按前 70% 日线（向下取整）的净收益率降序，含浮盈亏；同分按生成顺序，基准优先。无交易可能以零收益排在亏损组合之前。',
                    '仅第一名在剩余日线以 10 万元独立空仓验证，沿用历史预热与净成交成本规则。笔数和胜率仅计平仓；单次留出不保证未来表现。',
                ])