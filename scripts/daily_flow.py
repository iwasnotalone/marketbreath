"""Rank the complete AKShare market before applying the investable universe."""
import json
import math
import re
import subprocess
import sys


def top100(records, code_field, amount_field, unit):
    amounts = {}
    for record in records:
        code = str(record[code_field])[-6:]
        try:
            amount = float(record[amount_field]) * unit
        except (ValueError, TypeError):
            continue
        if re.fullmatch('[0-9]{6}', code) and math.isfinite(amount):
            amounts[code] = amount
    if len(amounts) < 100:
        raise ValueError('资金榜不足100只')
    ranked = sorted(amounts, key=amounts.get, reverse=True)[:100]
    return {code: (i, amounts[code]) for i, code in enumerate(ranked, 1)}


def eastmoney():
    # The first request in AKShare has no timeout. Bound the entire call.
    result = subprocess.run([sys.executable, '-X', 'utf8', __file__],
                            timeout=35, capture_output=True, check=True)
    return json.loads(result.stdout)


def ranking(records, warnings):
    try:
        return top100(eastmoney(), '代码', '今日主力净流入-净额', 1), '东财'
    except (subprocess.SubprocessError, OSError, ValueError, KeyError, TypeError):
        try:
            flows = top100(records, 'code', 'zljlr', 10000)
        except (ValueError, KeyError, TypeError):
            warnings.insert(0, '东财、腾讯资金榜均不可用，策略三未执行')
            return {}, '不可用'
        warnings.insert(0, '东财资金榜不可用，策略三使用腾讯全市场主力净流入前100')
        return flows, '腾讯'


if __name__ == '__main__':
    import akshare as ak
    frame = ak.stock_individual_fund_flow_rank(indicator='今日')
    print(frame[['代码', '今日主力净流入-净额']].to_json(orient='records'))
