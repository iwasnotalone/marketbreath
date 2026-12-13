"""Replay: pip install -r requirements.txt && python run_backtest.py"""
import importlib.util
import hashlib
import json
from contextlib import contextmanager
from pathlib import Path
import pandas as pd
import akquant as aq
from akquant.config import BacktestConfig, StrategyConfig, ChinaStockConfig, InstrumentConfig
from akquant.analyzer_plugin import AnalyzerTemplate


@contextmanager
def fixed_budget_adapter(matcher, asset_type):
    if matcher is None:
        yield
        return
    if aq.__version__ != '0.4.22':
        raise ValueError('固定金额撮合适配器要求 AKQuant 0.4.22')
    # In 0.4.22 run_backtest registers custom_matchers before ChinaMarket setup,
    # which replaces them. Install at the last pre-run setup boundary instead.
    # This runner is an isolated single-thread process; always restore the hook.
    engine_module = importlib.import_module('akquant.backtest.engine')
    original = engine_module.configure_engine_lifecycle_dispatch
    installed = False
    def configure(engine, strategies):
        nonlocal installed
        original(engine, strategies)
        engine.register_custom_matcher(asset_type, matcher)
        installed = True
    engine_module.configure_engine_lifecycle_dispatch = configure
    try:
        yield
        if not installed:
            raise ValueError('固定金额撮合器未安装，结果无效')
    finally:
        engine_module.configure_engine_lifecycle_dispatch = original


class FixedBudgetMatcher:
    """Next-open fills capped by the fixed cash budget, including buy commission."""
    def __init__(self, options, profile, frame):
        self.options, self.profile = options, profile
        self.limits = {str(r['date'])[:10]:(float(r.get('limit_up',0)),float(r.get('limit_down',0))) for r in frame.to_dict(orient='records')}
        self.seen, self.skips = set(), []
        self.error = None
        self.signal_cash = None

    def match(self, order, event, instrument, bar_index):
        try:
            return self.match_open(order,event,bar_index)
        except Exception as exc:
            self.error = str(exc)
            return None

    def match_open(self, order, event, bar_index):
        if not hasattr(event,'open') or event.timestamp <= order.created_at or event.volume <= 0:
            return None
        date = pd.Timestamp(event.timestamp,tz='UTC').tz_convert('Asia/Shanghai').date().isoformat()
        key = (str(order.id),date)
        if key in self.seen:
            return None
        self.seen.add(key)
        buy = order.side == aq.OrderSide.Buy
        price = float(event.open)*(1+self.options['slippageBps']/10000*(1 if buy else -1))
        up,down = self.limits.get(date,(0,0))
        if not self.profile['simulatedIndex'] and ((buy and up>0 and price>=up) or (not buy and down>0 and price<=down)):
            self.skips.append(dict(date=date,reason='开盘含滑点价格触及涨跌停，未成交',budget=self.options.get('fixedBuyAmount')))
            return None
        lot = self.profile['lotSize']
        remaining = float(order.quantity)-float(order.filled_quantity)
        quantity = remaining
        if buy:
            budget = self.options['fixedBuyAmount'] if self.options.get('sizingMode') == 'fixed_amount' else float('inf')
            if self.signal_cash is not None:
                budget = min(budget,self.signal_cash)
            affordable = min(budget/(1+self.options['commissionBps']/10000),budget-self.options['minCommission'])
            quantity = min(quantity,int(affordable/price//lot)*lot)
        if not self.profile['simulatedIndex']:
            capacity = int(float(event.volume)*self.options['volumeLimitPct']/100//lot)*lot
            quantity = min(quantity,capacity)
        if quantity <= 0 or (buy and quantity < self.profile['minBuy']):
            self.skips.append(dict(date=date,reason='开盘价格、可用资金或成交容量不足最低成交数量',budget=self.options.get('fixedBuyAmount')))
            return None
        # Fees and cash/position settlement remain the responsibility of AKQuant.
        return aq.Trade(f'fixed-{order.id}-{bar_index}',str(order.id),str(order.symbol),order.side,quantity,price,0.0,int(event.timestamp),int(bar_index))


def fund_settlement_strategy(base, events, matcher):
    class FundSettlementStrategy(base):
        """Engine cash includes dividend receivables; exclude them from spending until pay date."""
        def on_start(self):
            super().on_start()
            self.dividend_ledger = []
            self.settlement_daily = []
            self.settlement_seen = set()
            self.prior_quantity = 0
            self.unpaid = 0

        @property
        def cash(self):
            return super().cash - getattr(self,'unpaid',0)

        def on_bar(self, bar):
            date = pd.Timestamp(bar.timestamp,tz='UTC').tz_convert('Asia/Shanghai').date().isoformat()
            for event in events:
                if event['date'] <= date and event['date'] not in self.settlement_seen:
                    self.dividend_ledger.append(dict(**event,quantity=self.prior_quantity,amount=self.prior_quantity*event['cashPerShare']))
                    self.settlement_seen.add(event['date'])
            self.unpaid = sum(e['amount'] for e in self.dividend_ledger if e['payDate'] > date)
            super().on_bar(bar)
            self.prior_quantity = self.get_position(bar.symbol)
            matcher.signal_cash = max(0,float(self.cash))
            self.settlement_daily.append(dict(date=date,availableCash=float(self.cash),dividendReceivable=self.unpaid))
            if self.cash < -1e-6:
                raise ValueError('基金分红应收款被提前使用，结果无效')
    return FundSettlementStrategy


class CorporateActions(AnalyzerTemplate):
    def __init__(self, symbol, events):
        super().__init__(name='verified_corporate_actions')
        self.symbol, self.events, self.registered = symbol, events, False

    def on_start(self, context):
        for event in self.events:
            date = pd.Timestamp(event['date']).date()
            if event['cashPerShare']:
                context['engine'].add_corporate_action(aq.CorporateAction(self.symbol,date,aq.CorporateActionType.Dividend,event['cashPerShare']))
            if event['shareMultiplier'] != 1:
                context['engine'].add_corporate_action(aq.CorporateAction(self.symbol,date,aq.CorporateActionType.Split,event['shareMultiplier']))
        self.registered = True


def execution_profile(spec, options):
    asset = spec.get('assetType', 'stock')
    symbol = spec['symbol']
    fund = asset in ('etf', 'lof')
    index = asset == 'index'
    star = asset == 'stock' and symbol.startswith('688')
    return dict(assetType=asset, exchange=spec.get('exchange') or ('sh' if symbol[0] in '56' else 'sz'),
                symbol=symbol, simulatedIndex=index, lotSize=1 if index or star else 100,
                minBuy=200 if star else 1 if index else 100, tickSize=.001 if fund else .01,
                tPlusOne=False if index else options.get('fundSettlement', 't1') == 't1' if fund else True,
                stampTaxBps=options['stampTaxBps'] if asset == 'stock' else 0,
                fundLimitPct=options.get('fundLimitPct', 10) if fund else None,
                sizingMode=options.get('sizingMode','equity_pct'),fixedBuyAmount=options.get('fixedBuyAmount') if options.get('sizingMode')=='fixed_amount' else None)


def limit_pct(spec, options, date):
    asset = spec.get('assetType', 'stock')
    if asset == 'index':
        return None
    if asset in ('etf', 'lof'):
        return options.get('fundLimitPct', 10)
    if spec['symbol'].startswith('688'):
        return 20
    if spec['symbol'].startswith(('300', '301')) and date >= '2020-08-24':
        return 20
    return 10


def minimum_buy_check(order, strategy):
    if order.side == 'buy' and order.quantity < 200:
        return '科创板买入申报至少 200 股'
    return None


def run(folder):
    folder = Path(folder)
    if (folder / "data_manifest.json").exists():
        manifest = json.loads((folder / "data_manifest.json").read_text(encoding="utf-8"))
        for filename, key in [("data.csv", "csvSha256"), ("strategy.py", "codeHash")]:
            if hashlib.sha256((folder / filename).read_bytes()).hexdigest() != manifest[key]:
                raise ValueError(f"{filename} changed since the original run; verify the snapshot before replay")
        if 'corporateActionsSha256' in manifest and hashlib.sha256((folder/'corporate_actions.json').read_bytes()).hexdigest() != manifest['corporateActionsSha256']:
            raise ValueError('corporate_actions.json changed since the original run')
    options = json.loads((folder / "backtest_config.json").read_text(encoding="utf-8"))
    loader = importlib.util.spec_from_file_location("compiled_strategy", folder / "strategy.py")
    module = importlib.util.module_from_spec(loader)
    # Always execute the verified source, never timestamp-based stale bytecode.
    exec(compile((folder / 'strategy.py').read_text(encoding='utf-8'), str(folder / 'strategy.py'), 'exec'), module.__dict__)
    module.GeneratedStrategy.trade_start_ns = pd.Timestamp(options["start"], tz="Asia/Shanghai").value
    events = json.loads((folder/'corporate_actions.json').read_text(encoding='utf-8')) if (folder/'corporate_actions.json').exists() else []
    module.GeneratedStrategy.corporate_actions = events
    corporate = CorporateActions(module.SPEC['symbol'],events)
    frame = pd.read_csv(folder / "data.csv", dtype={"symbol": str})
    frame["date"] = pd.to_datetime(frame["date"])
    profile = execution_profile(module.SPEC, options)
    fixed = options.get('sizingMode') == 'fixed_amount'
    if fixed and not (0 < options.get('fixedBuyAmount',0) <= options['capital']):
        raise ValueError('固定买入预算必须大于0且不超过初始资金')
    module.GeneratedStrategy.sizing_mode = options.get('sizingMode','equity_pct')
    module.GeneratedStrategy.fixed_buy_amount = options.get('fixedBuyAmount',0)
    module.GeneratedStrategy.buy_commission_rate = options['commissionBps']/10000
    module.GeneratedStrategy.buy_min_commission = options['minCommission']
    module.GeneratedStrategy.buy_slippage = options['slippageBps']/10000
    module.GeneratedStrategy.buy_lot_size = profile['lotSize']
    module.GeneratedStrategy.minimum_buy = profile['minBuy']
    fund_settlement = profile['assetType'] in ('etf','lof') and bool(events)
    matcher = FixedBudgetMatcher(options,profile,frame) if fixed or fund_settlement else None
    strategy = fund_settlement_strategy(module.GeneratedStrategy,events,matcher) if fund_settlement else module.GeneratedStrategy
    config = BacktestConfig(
        strategy_config=StrategyConfig(
            initial_cash=options["capital"], commission_rate=options["commissionBps"] / 10000,
            min_commission=options["minCommission"], stamp_tax_rate=profile['stampTaxBps'] / 10000,
            transfer_fee_rate=0, slippage={"type": "percent", "value": options["slippageBps"] / 10000},
            volume_limit_pct=0 if profile['simulatedIndex'] else options["volumeLimitPct"] / 100, exit_on_last_bar=False,
        ), china_stock=ChinaStockConfig(enforce_price_limit=not profile['simulatedIndex']), show_progress=False,
        instruments_config=[InstrumentConfig(symbol=module.SPEC['symbol'], asset_type='FUND' if profile['assetType'] in ('etf','lof') else 'STOCK',
            lot_size=profile['lotSize'], tick_size=profile['tickSize'], sellable_after_days=1 if profile['tPlusOne'] else 0)],
    )
    with fixed_budget_adapter(matcher,aq.AssetType.Fund if profile['assetType'] in ('etf','lof') else aq.AssetType.Stock):
        result = aq.run_backtest(data=frame, strategy=strategy, symbols=[module.SPEC["symbol"]], config=config,
                                 t_plus_one=profile['tPlusOne'], lot_size=profile['lotSize'], show_progress=False,
                                 analyzer_plugins=[corporate],
                                 pre_trade_checks=[minimum_buy_check] if profile['minBuy'] == 200 else [])
    if not corporate.registered:
        raise ValueError('公司行为注册失败，结果无效')
    if matcher and matcher.error:
        raise ValueError('固定金额撮合失败：'+matcher.error)
    if fund_settlement:
        daily = getattr(result.strategy,'settlement_daily',[])
        if len(daily) != len(frame) or any(r['availableCash'] < -1e-6 for r in daily):
            raise ValueError('基金分红结算账本不完整或应收款被提前使用，结果无效')
    if fixed and not result.executions_df.empty:
        buys = result.executions_df.query("side == 'buy'").copy()
        if not buys.empty:
            buys['cost'] = buys['price']*buys['quantity']+buys['commission']
            if (buys.groupby('order_id')['cost'].sum() > options['fixedBuyAmount']+1e-6).any():
                raise ValueError('固定金额成交超过预算，结果无效')
    skips = getattr(result.strategy,'sizing_skips',[]) + (matcher.skips if matcher else [])
    (folder/'dividend_ledger.json').write_text(json.dumps(getattr(result.strategy,'dividend_ledger',[]),ensure_ascii=False),encoding='utf-8')
    pd.DataFrame(getattr(result.strategy,'settlement_daily',[])).to_csv(folder/'cash_settlement.csv',index=False)
    (folder/'sizing_skips.json').write_text(json.dumps(skips,ensure_ascii=False),encoding='utf-8')
    result.trades_df.to_csv(folder / "trades.csv", index=False)
    result.orders_df.to_csv(folder / "orders.csv", index=False)
    result.executions_df.to_csv(folder / 'executions.csv', index=False)
    equity = result.equity_curve_daily.rename("equity")
    equity = equity[equity.index.astype(str).str[:10] >= options["start"]]
    equity.to_csv(folder / "equity.csv")
    result.metrics_df.to_csv(folder / "engine_metrics.csv")
    return result, equity


if __name__ == "__main__":
    run(Path(__file__).resolve().parent)
    print("Completed: equity.csv, trades.csv, orders.csv, engine_metrics.csv")
