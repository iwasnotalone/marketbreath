"""Trusted compiler output only. Invoked by server/ai-backtest.mjs, never a public code runner."""
import hashlib
import importlib.metadata
import json
import math
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path
from uuid import UUID

from research_worker import DATA, emit
from ai_market_data import fetch_asset_data


def jsonable_frame(frame):
    return json.loads(frame.to_json(orient="records", date_format="iso"))


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False, indent=2), encoding="utf-8")


def prepare_frame(data, spec, config):
    import pandas as pd
    from ai_run_template import limit_pct
    actions = data.get('actionDates', [])
    if any(config['start'] <= date <= config['end'] for date in actions):
        raise ValueError('区间包含尚未支持的基金拆分或份额折算，请选择不跨该事件的区间；已核验的现金分红可以跨期回测')
    warmup_cutoff = max((date for date in actions if date < config['start']), default='')
    active = [r for r in data["rows"] if config["start"] <= r["date"] <= config["end"]]
    if len(active) < 2:
        raise ValueError("回测区间至少需要两个有效交易日")
    corporate = [a for a in data.get('corporateActions', []) if a['date'] > warmup_cutoff]
    data['corporateActions'] = corporate
    for action in corporate:
        increment = 1 if spec['symbol'].startswith('688') else 100
        if abs(increment * action['shareMultiplier'] - round(increment * action['shareMultiplier'])) > 1e-8:
            raise ValueError(f"{action['date']} 股份调整可能产生零碎股，暂不支持零碎股分配记账")
        if any(action['recordDate'] < r['date'] < action['date'] and r['volume'] > 0 for r in data['rows']):
            raise ValueError(f"{action['date']} 登记日与除权日之间存在可交易日，暂不支持独立权益登记记账")
    # Every factor change must have a verified event. Unknown rights issues remain blocked.
    for before, after in zip(data['rows'], data['rows'][1:]):
        if after['date'] > config['end']:
            break
        if before['factor'] != after['factor'] and not any(before['date'] < a['date'] <= after['date'] for a in corporate):
            raise ValueError(f"{after['date']} 存在除权除息，但缺少可核验的实施明细（或为未支持的配股），不能据复权因子推算现金")
    rows, previous_close = [], None
    for r in data["rows"]:
        if r['date'] <= warmup_cutoff:
            continue
        if r["date"] > config["end"]:
            break
        row = {k: r[k] for k in ["open", "high", "low", "close"]}
        events = [a for a in corporate if (rows[-1]['date'] if rows else '') < a['date'] <= r['date']]
        for event in events:
            if previous_close:
                previous_close = (previous_close-event['cashPerShare']) / event['shareMultiplier']
        row.update(date=r["date"], volume=r["volume"], symbol=spec["symbol"])
        pct = limit_pct(spec, config, r['date'])
        digits = 3 if spec.get('assetType') in ('etf','lof') else 2
        row["limit_up"] = round(previous_close * (1 + pct / 100) + 1e-8, digits) if previous_close and pct else 0
        row["limit_down"] = round(previous_close * (1 - pct / 100) + 1e-8, digits) if previous_close and pct else 0
        rows.append(row)
        previous_close = row["close"]
    periods = [int(o.get('period', 9 if o.get('name') == 'j' else 1)) + o.get('lag', 0) + 1
               for group in ('entry','exit') for c in spec[group]['conditions'] for o in (c['left'], c['right'])]
    if sum(r['date'] < config['start'] and r['volume'] > 0 for r in rows) < max(periods, default=2):
        raise ValueError('区间前有效预热日线不足（新上市或基金分红拆分后），请推迟开始日期')
    return pd.DataFrame(rows), active


def main():
    import pandas as pd
    import akquant
    from akquant.mcp.service.check import check_strategy
    from akquant.mcp.service.paths import make_config
    from ai_run_template import run, execution_profile
    request = json.loads(sys.stdin.read())
    config, code = request["input"], request["code"]
    artifact = str(UUID(request["artifactId"]))
    if hashlib.sha256(code.encode()).hexdigest() != config["codeHash"]:
        raise ValueError("策略脚本校验失败")
    if akquant.__version__ != "0.4.22":
        raise ValueError("本版脚本需要 AKQuant 0.4.22，请安装 requirements-ai.txt")
    folder = DATA / "ai-runs" / artifact
    folder.mkdir(parents=True, exist_ok=False)
    # Keep canonical LF bytes on Windows too: the compiler hashes UTF-8/LF code.
    (folder / "strategy.py").write_text(code, encoding="utf-8", newline="\n")
    write_json(folder / "strategy_spec.json", config["spec"])
    write_json(folder / "backtest_config.json", config)
    shutil.copyfile(Path(__file__).with_name("ai_run_template.py"), folder / "run_backtest.py")
    emit("progress", message="正在检查策略语法和 AKQuant 接口")
    validation = check_strategy(make_config(root=folder), "strategy.py", strategy_attr="GeneratedStrategy")
    write_json(folder / "validation.json", validation)
    if not validation["ok"]:
        raise ValueError("策略静态检查未通过：" + json.dumps(validation["diagnostics"], ensure_ascii=False)[:1500])
    emit("progress", message="正在用合成行情试跑（仅检查运行，不计入正式结果）")
    with tempfile.TemporaryDirectory(prefix="ai-smoke-") as temp:
        smoke = Path(temp)
        shutil.copyfile(folder / "strategy.py", smoke / "strategy.py")
        dates = pd.bdate_range("2020-01-01", periods=300)
        smoke_config = {**config, "start": str(dates[260].date()), "end": str(dates[-1].date())}
        write_json(smoke / "backtest_config.json", smoke_config)
        values = [10 + math.sin(i / 8) for i in range(300)]
        pd.DataFrame({"date": dates, "symbol": config["symbol"], "open": values,
                      "high": [x + .2 for x in values], "low": [x - .2 for x in values],
                      "close": values, "volume": 1e7, "limit_up": 100, "limit_down": .01}).to_csv(smoke / "data.csv", index=False)
        run(smoke)
    validation["smoke"] = {"passed": True, "source": "synthetic", "bars": 300, "note": "仅运行检查，不证明策略语义或收益有效"}
    write_json(folder / "validation.json", validation)
    emit("progress", message="检查完成，正在读取真实 AKShare 行情")
    data = fetch_asset_data(config['spec'], config["end"], config["start"])
    frame, active = prepare_frame(data, config["spec"], config)
    write_json(folder / 'corporate_actions.json', data.get('corporateActions', []))
    frame.to_csv(folder / "data.csv", index=False)
    manifest = {k: data[k] for k in ["source", "dataVersion", "collectedAt", "asOf"]}
    manifest.update(executionProfile=execution_profile(config['spec'], config), volumeUnit=data.get('volumeUnit'), actionDates=data.get('actionDates', []), corporateActions=data.get('corporateActions', []), corporateActionsSha256=hashlib.sha256((folder / 'corporate_actions.json').read_bytes()).hexdigest())
    manifest.update(first=active[0]["date"], last=active[-1]["date"], rows=len(frame), pythonVersion=sys.version, codeHash=config["codeHash"], compilerVersion=config["compilerVersion"],
                    csvSha256=hashlib.sha256((folder / "data.csv").read_bytes()).hexdigest())
    write_json(folder / "data_manifest.json", manifest)
    versions = dict(sorted((d.metadata['Name'], d.version) for d in importlib.metadata.distributions() if d.metadata['Name'] not in ['pip', 'setuptools']))
    (folder / "requirements.txt").write_text("\n".join(f"{k}=={v}" for k, v in versions.items()) + "\n", encoding="utf-8")
    emit("progress", message="正在执行 AKQuant 正式回测并保存明细")
    result, equity = run(folder)
    from ai_chart_data import chart_data
    visualization = chart_data(folder, frame, result, config, data.get('corporateActions', []))
    sizing_skips = json.loads((folder/'sizing_skips.json').read_text(encoding='utf-8'))
    dividend_ledger = json.loads((folder/'dividend_ledger.json').read_text(encoding='utf-8'))
    settlement = getattr(result.strategy,'settlement_daily',[])
    write_json(folder / 'chart.json', visualization)
    if equity.empty:
        raise ValueError("引擎没有返回回测区间的权益记录")
    capital = config["capital"]
    peak = float(capital)
    curve = []
    for date, value in equity.items():
        value = float(value)
        peak = max(peak, value)
        curve.append({"date": str(date)[:10], "equity": value, "drawdownPct": (value / peak - 1) * 100})
    engine = result.metrics_df["value"]
    def metric(name):
        value = engine.get(name)
        try:
            number = float(value)
            return number if math.isfinite(number) else None
        except (ValueError, TypeError):
            return None
    response = {"type": "ai-backtest", "engine": "AKQuant " + akquant.__version__, "spec": config["spec"], "manifest": manifest, 'visualization':visualization, 'sizingSkips':sizing_skips,
                'dividendLedger':[e for e in dividend_ledger if e['amount']>0], 'cashSettlement':settlement[-1] if settlement else None,
                "validation": validation, "curve": curve,
                "metrics": {"returnPct": (curve[-1]["equity"] / capital - 1) * 100,
                            "maxDrawdownPct": -min(x["drawdownPct"] for x in curve),
                            "finalEquity": curve[-1]["equity"], "closedTrades": metric("closed_trade_count"),
                            "winRate": metric("win_rate") if metric("closed_trade_count") else None, "totalCommission": metric("total_commission")},
                "trades": jsonable_frame(result.trades_df.head(300)), "orders": jsonable_frame(result.orders_df.head(300)),
                "tradeCount": len(result.trades_df), "orderCount": len(result.orders_df),
                "limitations": ["单标的、日线、只做多；当前可获取样本，未覆盖退市样本与历史 ST 身份。",
                                 "所有条件（包括止盈止损）收盘确认，下一交易日开盘尝试成交；止损幅度不是保证成交亏损上限。",
                                 "常规涨跌幅：主板10%，创业板2020-08-24起20%（此前10%），科创板20%；基金采用所选10%/20%。未覆盖上市初期、历史特殊规则；触板保守不成交。指数模拟不设涨跌停。",
                                 "成交容量按当日总成交量比例限制，不等同于开盘时可成交数量；未成交订单在下个有效收盘撤销。",
                                 "使用未复权真实价格成交；已核验且同日到账的现金分红、股份调整由AKQuant记账，均线历史在事件日调整至当日尺度。分红为税前金额，未模拟持有期差异红利税。基金现金分红按下述应收款方式处理；未知配股、股票延迟到账或明细缺失仍拒绝运行。期末不强制平仓。",
                                 "本结果为单一区间回测，尚未进行样本外验证、参数敏感性和成本压力测试。"]}
    profile = manifest['executionProfile']
    if config.get('sizingMode') == 'fixed_amount':
        response['limitations'].insert(0,f"每次固定买入预算 {config['fixedBuyAmount']:,.2f} 元，含买入费用，不随权益复利放大；覆盖策略中的仓位百分比。现金不足预算时跳过。按信号收盘预估数量，次日开盘上涨按预算缩量、下跌不增加原委托数量；仍受交易单位、容量与涨跌停约束，实际投入可低于预算。")
    if profile['simulatedIndex']:
        response['limitations'].insert(0, '指数点位模拟：指数不能直接买卖，按每点1元、整数单位、T+0模拟，无印花税、无成交容量限制；佣金和滑点仅为假设，结果不代表ETF或期货收益。指数成交量仅用于信号。')
    elif profile['assetType'] in ('etf', 'lof'):
        response['limitations'].insert(0, f"场内 {profile['assetType'].upper()}：100份一手，价格最小单位0.001元，无股票印花税；交收假设{'T+1' if profile['tPlusOne'] else 'T+0'}、涨跌幅{profile['fundLimitPct']}%，需按具体品种核对；仅日线场内买卖，不包含申赎、场内外转换。")
        response['limitations'].append('基金现金分红按核验明细处理：除息日确认为应收分红并计入权益，发放日前不可用于买入，发放日起转为可用现金。原生引擎现金包含应收款，交易适配器将其隔离；cash_settlement.csv 区分可用现金与应收款，dividend_ledger.json 保存分红权益明细。基金拆分、份额折算和日期不明的事件仍拒绝；均线在除息日调整，成交始终使用未复权价格。')
    else:
        response['limitations'].insert(0, f"股票T+1；买入最低{profile['minBuy']}股、按{profile['lotSize']}股递增。印花税采用配置值，不自动追溯历史税率。")
    if data.get('corporateActions'):
        response['limitations'].append('账户权益包含引擎公司行为记账；成交配对表和胜率是引擎的交易价格统计，不能直接作为含分红的单笔总回报。止盈止损仍按持仓成交成本与原始收盘价比较。')
    write_json(folder / "result.json", response)
    (folder / "README.txt").write_text("安装 requirements.txt 后运行 python run_backtest.py。使用本包 data.csv，不重新下载。\n正式结果见 result.json，全部成交/委托/权益见 CSV。\n" + "\n".join(response["limitations"]), encoding="utf-8")
    with zipfile.ZipFile(folder / "backtest.zip", "w", zipfile.ZIP_DEFLATED) as archive:
        for file in folder.iterdir():
            if file.is_file() and file.suffix in [".py", ".json", ".csv", ".txt"]:
                archive.write(file, file.name)
    emit("result", result=response)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        emit("error", message=str(exc))
        sys.exit(1)
