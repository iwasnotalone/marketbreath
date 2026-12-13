"""Manual, opt-in network check; never substitutes fake data on a failed source."""
from ai_market_data import fetch_asset_data


def check(case):
    try:
        data = fetch_asset_data(dict(zip(('assetType','exchange','symbol'),case)), '2026-12-10','2026-10-12')
        return case, len(data['rows']), data['asOf'], data.get('actionDates', [])[-5:]
    except Exception as exc:
        return case, type(exc).__name__, str(exc)[:300]


if __name__ == '__main__':
    cases=[('stock','sz','300750'),('stock','sh','688981'),('index','sh','000001'),('etf','sh','510300'),('lof','sz','161725')]
    for case in cases:
        print(check(case), flush=True)
