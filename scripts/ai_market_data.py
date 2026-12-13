"""Exchange-traded assets only; never substitute NAVs or synthetic market data."""
import hashlib
import json
import math
import re
from datetime import datetime, timedelta
from research_worker import DATA, TZ, fetch_data


def normalize_rows(frame, fund=False):
    if fund:
        frame = frame.rename(columns={'日期':'date','开盘':'open','最高':'high','最低':'low','收盘':'close','成交量':'volume'})
    rows = []
    for r in frame.to_dict(orient='records'):
        values = {k:float(r[k]) for k in ('open','high','low','close','volume')}
        if fund:
            values['volume'] *= 100  # Eastmoney exchange fund kline volume is in lots of 100 units.
        if any(not math.isfinite(v) or v < 0 for v in values.values()) or min(values[k] for k in ('open','high','low','close')) <= 0:
            raise ValueError('行情价格或成交量无效')
        if values['high'] < max(values['open'], values['close']) or values['low'] > min(values['open'], values['close']):
            raise ValueError('日线高低价校验失败')
        date = str(r['date'])[:10]
        datetime.strptime(date, '%Y-%m-%d')
        rows.append(dict(date=date, factor=1, **values))
    rows.sort(key=lambda r:r['date'])
    if len({r['date'] for r in rows}) != len(rows):
        raise ValueError('行情包含重复日期')
    return rows


def fund_action_dates(ak, symbol):
    dates = set()
    for indicator in ('分红送配详情', '拆分详情'):
        frame = ak.fund_open_fund_info_em(symbol=symbol, indicator=indicator)
        if frame.empty:
            continue
        # Include registration/payment dates conservatively as well as ex-dates.
        columns = [c for c in frame.columns if any(x in str(c) for x in ('日期', '登记日', '除息日', '发放日', '拆分折算日'))]
        if not columns:
            raise ValueError('无法核验基金分红/拆分日期，停止回测')
        for column in columns:
            for value in frame[column]:
                text = str(value)[:10]
                if re.fullmatch(r'\d{4}-\d{2}-\d{2}', text):
                    dates.add(text)
                elif str(value).strip() not in ('---', '--', '-', 'nan', 'NaT', ''):
                    raise ValueError('基金公司行为日期格式无法识别')
    return sorted(dates)


def fund_actions(ak, symbol, begin, end):
    dividends = ak.fund_open_fund_info_em(symbol=symbol, indicator='分红送配详情')
    splits = ak.fund_open_fund_info_em(symbol=symbol, indicator='拆分详情')
    actions, seen, split_dates = [], {}, []
    for row in splits.to_dict(orient='records'):
        date = str(row.get('拆分折算日', ''))[:10]
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', date):
            raise ValueError('基金拆分日期无法核验')
        split_dates.append(date)
    for row in dividends.to_dict(orient='records'):
        date = str(row.get('除息日', ''))[:10]
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', date):
            raise ValueError('基金除息日期无法核验')
        if not begin <= date <= end:
            continue
        record, pay = str(row.get('权益登记日', ''))[:10], str(row.get('分红发放日', ''))[:10]
        amount = re.fullmatch(r'每10份派现金([0-9]+(?:\.[0-9]+)?)元', str(row.get('每10份分红', '')).strip())
        if not amount or not all(re.fullmatch(r'\d{4}-\d{2}-\d{2}', d) for d in (record,pay)) or not record < date <= pay:
            raise ValueError(f'{date} 基金分红金额、登记日或发放日无法核验')
        for value in (date,record,pay):datetime.strptime(value,'%Y-%m-%d')
        cash = float(amount[1])/10
        if not math.isfinite(cash) or cash <= 0:
            raise ValueError('基金分红金额无效')
        action = dict(date=date,recordDate=record,payDate=pay,cashPerShare=cash,shareMultiplier=1,
                      source='AKShare / 东方财富基金分红明细',taxBasis='gross')
        if date in seen and seen[date] != action:
            raise ValueError(f'{date} 基金分红记录冲突')
        if date not in seen:actions.append(action)
        seen[date] = action
    return sorted(actions,key=lambda a:a['date']), sorted(set(split_dates))


def fetch_asset_data(spec, end, start):
    asset = spec.get('assetType', 'stock')
    symbol = spec['symbol']
    exchange = spec.get('exchange') or ('sh' if symbol[0] in '56' else 'sz')
    if asset == 'stock':
        from ai_corporate_actions import stock_actions
        data = fetch_data(symbol, end, start)
        changed = any(a['factor'] != b['factor'] for a,b in zip(data['rows'],data['rows'][1:]))
        actions = stock_actions(symbol, data['rows'][0]['date'], data['asOf']) if changed else []
        return {**data, 'assetType':asset, 'exchange':exchange, 'volumeUnit':'shares', 'corporateActions':actions}
    import akshare as ak
    now = datetime.now(TZ)
    effective = datetime.strptime(end, '%Y-%m-%d').date()
    if effective > now.date():
        raise ValueError('不能使用未来日期')
    if effective == now.date() and now.hour * 60 + now.minute < 910:
        effective -= timedelta(days=1)
    begin = (datetime.strptime(start, '%Y-%m-%d') - timedelta(days=420)).strftime('%Y%m%d')
    cache = DATA / 'research-cache' / f'ai-assets-v2-{asset}-{exchange}-{symbol}-{begin}-{effective}-{now.date()}.json'
    if cache.exists():
        return json.loads(cache.read_text(encoding='utf-8'))
    actions = []
    corporate = []
    em_fund = False
    if asset == 'index':
        daily = getattr(ak, 'index_zh_daily_tx', None) or getattr(ak, 'stock_zh_index_daily_tx')
        frame = daily(symbol=exchange+symbol, start_date=begin, end_date=effective.strftime('%Y%m%d'))
        source = 'AKShare / 腾讯指数日线（指数点位模拟）'
    else:
        # Tencent provides raw exchange prices and already normalizes volume to units.
        # Prefer it to Eastmoney push2, which frequently rate-limits this environment.
        try:
            frame = ak.stock_zh_a_hist_tx(symbol=exchange+symbol, start_date=begin, end_date=effective.strftime('%Y%m%d'), adjust='')
            source = 'AKShare / 腾讯场内基金未复权日线、东方财富分红拆分记录'
        except Exception:
            daily = ak.fund_etf_hist_em if asset == 'etf' else ak.fund_lof_hist_em
            frame = daily(symbol=symbol, period='daily', start_date=begin, end_date=effective.strftime('%Y%m%d'), adjust='')
            em_fund = True
            source = 'AKShare / 东方财富场内基金未复权日线及分红拆分记录'
        corporate, actions = fund_actions(ak, symbol, datetime.strptime(begin,'%Y%m%d').date().isoformat(),str(effective))
    rows = [r for r in normalize_rows(frame, em_fund) if begin <= r['date'].replace('-','') and r['date'] <= str(effective)]
    if len(rows) < 2:
        raise ValueError('标的没有足够有效行情，请核对资产类别、交易所和上市日期')
    payload = dict(symbol=symbol, assetType=asset, exchange=exchange, rows=rows, actionDates=actions,corporateActions=corporate,
                   volumeUnit='fund_units' if asset in ('etf','lof') else 'underlying_shares',
                   source=source, collectedAt=now.isoformat(), asOf=rows[-1]['date'],
                   dataVersion=hashlib.sha256(json.dumps([rows, actions, corporate], sort_keys=True).encode()).hexdigest())
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
    return payload
