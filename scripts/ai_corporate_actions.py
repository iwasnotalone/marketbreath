"""Verified stock distributions. Do not infer cash dividends from price factors."""
import json
import math
from datetime import datetime
from research_worker import DATA, TZ


def stock_actions(symbol, begin, end):
    import akshare as ak
    path = DATA / 'research-cache' / f'corporate-v1-{symbol}-{datetime.now(TZ).date()}.json'
    if path.exists():
        records = json.loads(path.read_text(encoding='utf-8'))
    else:
        frame = ak.stock_dividend_cninfo(symbol=symbol)
        records = json.loads(frame.to_json(orient='records', date_format='iso', force_ascii=False))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(records, ensure_ascii=False), encoding='utf-8')
    actions, seen = [], set()
    for r in records:
        fingerprint = json.dumps(r, sort_keys=True, ensure_ascii=False)
        if fingerprint in seen:
            continue
        seen.add(fingerprint)
        date = str(r.get('除权日') or '')[:10]
        if not begin <= date <= end:
            continue
        def number(key):
            value = r.get(key)
            value = 0 if value is None else float(value)
            if not math.isfinite(value) or value < 0:
                raise ValueError('公司行为金额或比例无效')
            return value / 10
        cash, bonus = number('派息比例'), number('送股比例') + number('转增比例')
        record = str(r.get('股权登记日') or '')[:10]
        pay = str(r.get('派息日') or '')[:10]
        shares = str(r.get('股份到账日') or '')[:10]
        if not record or record >= date:
            raise ValueError(f'{date} 公司行为缺少可靠股权登记日')
        if cash and pay != date:
            raise ValueError(f'{date} 分红发放日与除息日不同，暂不支持延迟应收分红记账')
        if bonus and shares != date:
            raise ValueError(f'{date} 红股到账日期不明确或晚于除权日，暂不支持未上市股份记账')
        if cash or bonus:
            component = f"{r.get('分红类型')} / {r.get('报告时间')}"
            existing = next((a for a in actions if a['date'] == date), None)
            if existing:
                if existing['recordDate'] != record or existing['payDate'] != (pay or None) or component in existing['components']:
                    raise ValueError(f'{date} 同日分红方案冲突，需核对实施明细')
                existing['cashPerShare'] += cash
                existing['shareMultiplier'] += bonus
                existing['components'].append(component)
            else:
                actions.append(dict(date=date, recordDate=record, payDate=pay or None, cashPerShare=cash,
                                    shareMultiplier=1+bonus, source='AKShare / 巨潮资讯实施分红', taxBasis='gross',components=[component]))
    actions.sort(key=lambda a:a['date'])
    return actions
