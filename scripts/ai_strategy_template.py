"""Generated from validated rules. All signals are close-confirmed / next-open."""
import base64
import json
from collections import deque
from akquant import Strategy

SPEC = json.loads(base64.b64decode("__SPEC_BASE64__"))


class RuleState:
    def __init__(self):
        self.rows = deque(maxlen=252)
        self.k = self.d = 50.0
        self.previous = None
        self.frames = deque(maxlen=21)

    def rebase(self, cash, multiplier):
        # Only known events through this bar: no future-adjusted execution prices.
        seen = set()
        def adjust(values):
            if not values or id(values) in seen:
                return
            seen.add(id(values))
            for key in list(values):
                if key in ('open','high','low','close') or key.startswith('sma:'):
                    if values[key] is not None:
                        values[key] = (values[key] - cash) / multiplier
            for old in values.get('_history', ()):
                adjust(old)
        for row in [*self.rows, *self.frames, self.previous]:
            adjust(row)

    def push(self, row):
        self.rows.append(dict(row))
        rows = list(self.rows)
        current = dict(row)
        current["j"] = None
        if len(rows) >= 9:
            hi = max(x["high"] for x in rows[-9:])
            lo = min(x["low"] for x in rows[-9:])
            rsv = (row["close"] - lo) / (hi - lo) * 100 if hi > lo else 50
            self.k = (2 * self.k + rsv) / 3
            self.d = (2 * self.d + self.k) / 3
            current["j"] = 3 * self.k - 2 * self.d
        for period in PERIODS:
            current[f"sma:{period}"] = sum(x["close"] for x in rows[-period:]) / period if len(rows) >= period else None
            current[f"volume_mean:{period}"] = sum(x["volume"] for x in rows[-period-1:-1]) / period if len(rows) > period else None
        # Keep snapshots without nested history to bound memory. Lag is measured
        # relative to this bar; cross operators then shift both operands once more.
        history = tuple(self.frames)
        self.frames.append(dict(current))
        current['_history'] = history
        previous, self.previous = self.previous, current
        return current, previous


PERIODS = sorted({v["period"] for group in (SPEC["entry"], SPEC["exit"]) for c in group["conditions"] for v in (c["left"], c["right"]) if "period" in v})


def operand_value(operand, values):
    if values is None:
        return None
    kind = operand["kind"]
    if kind == "constant":
        return operand["value"]
    lag = operand.get('lag', 0)
    if lag:
        history = values.get('_history', ())
        if len(history) < lag:
            return None
        values = history[-lag]
    return values.get(operand["name"] if kind == "field" else f'{kind}:{operand["period"]}')


def matches(group, current, previous):
    results = []
    for condition in group["conditions"]:
        left = operand_value(condition["left"], current)
        right = operand_value(condition["right"], current)
        if left is None or right is None:
            results.append(False)
            continue
        right *= condition["multiplier"]
        op = condition["op"]
        if op.startswith("cross_"):
            pl = operand_value(condition["left"], previous)
            pr = operand_value(condition["right"], previous)
            if pl is None or pr is None:
                results.append(False)
                continue
            pr *= condition["multiplier"]
            value = pl <= pr and left > right if op == "cross_above" else pl >= pr and left < right
        else:
            value = {"gt": left > right, "gte": left >= right, "lt": left < right, "lte": left <= right}[op]
        results.append(value)
    return bool(results) and (all(results) if group["match"] == "all" else any(results))


class GeneratedStrategy(Strategy):
    trade_start_ns = 0
    corporate_actions = []
    sizing_mode = 'equity_pct'
    fixed_buy_amount = 0
    buy_commission_rate = 0
    buy_min_commission = 0
    buy_slippage = 0
    buy_lot_size = 100
    minimum_buy = 100

    def on_start(self):
        self.rules = RuleState()
        self.held = 0
        self.had_position = False
        self.applied_actions = set()
        self.sizing_skips = []

    def on_bar(self, bar):
        from datetime import datetime, timezone, timedelta
        date = datetime.fromtimestamp(bar.timestamp / 1e9, timezone(timedelta(hours=8))).date().isoformat()
        for action in self.corporate_actions:
            if action['date'] <= date and action['date'] not in self.applied_actions:
                self.rules.rebase(action['cashPerShare'], action['shareMultiplier'])
                self.applied_actions.add(action['date'])
        if bar.volume <= 0:
            return
        current, previous = self.rules.push({"open": bar.open, "high": bar.high, "low": bar.low, "close": bar.close, "volume": bar.volume})
        if bar.timestamp < self.trade_start_ns:
            return
        position = self.get_position(bar.symbol)
        just_exited = self.had_position and position <= 0
        self.had_position = position > 0
        # Expire unfilled/partially filled orders after one eligible execution bar.
        self.cancel_all_orders(bar.symbol)
        if position > 0:
            self.held += 1
            detail = self.get_position_detail(bar.symbol)
            cost = detail.avg_price or 0
            change = (bar.close / cost - 1) * 100 if cost > 0 else 0
            stop = SPEC["stopLossPct"] is not None and change <= -SPEC["stopLossPct"]
            profit = SPEC["takeProfitPct"] is not None and change >= SPEC["takeProfitPct"]
            expired = SPEC["maxHoldingBars"] is not None and self.held >= SPEC["maxHoldingBars"]
            if stop or profit or expired or matches(SPEC["exit"], current, previous):
                reason = '收盘止损' if stop else '收盘止盈' if profit else '持仓期限到期' if expired else '卖出规则满足'
                self.order_target_percent(symbol=bar.symbol, target_percent=0.0, tag=reason)
        else:
            self.held = 0
            if not just_exited and matches(SPEC["entry"], current, previous):
                if self.sizing_mode == 'fixed_amount':
                    budget = self.fixed_buy_amount
                    if self.cash + 1e-8 < budget:
                        self.sizing_skips.append(dict(date=date,reason='可用现金不足固定买入预算',availableCash=float(self.cash),budget=budget))
                        return
                    price = bar.close * (1 + self.buy_slippage)
                    quantity = int(min(budget/(1+self.buy_commission_rate),budget-self.buy_min_commission)/price//self.buy_lot_size)*self.buy_lot_size
                    if quantity < self.minimum_buy:
                        self.sizing_skips.append(dict(date=date,reason='固定预算不足最低买入数量',availableCash=float(self.cash),budget=budget))
                        return
                    self.buy(symbol=bar.symbol,quantity=quantity,tag='买入规则满足（固定金额）')
                else:
                    self.order_target_percent(symbol=bar.symbol, target_percent=SPEC["positionPct"] / 100, tag='买入规则满足')
