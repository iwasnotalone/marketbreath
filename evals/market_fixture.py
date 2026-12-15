"""Replay fixed synthetic quotes via the real Python lab API."""
import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import lab_runtime as lab


def write_cache(root, symbol, rank, prices):
    rows = []
    for day, (raw, factor, adjusted) in enumerate(prices, 1):
        rows.append(dict(date=f'2026-12-0{day}', open=raw, high=raw, low=raw, close=raw,
                         volume=1000, factor=factor, signalClose=adjusted,
                         signalHigh=adjusted, signalLow=adjusted))
    data = dict(symbol=symbol, name=symbol, rows=rows, rank=rank, amount=3000 - rank * 1000,
                dataVersion='fixture', source='synthetic')
    name = f"{symbol}-{rows[0]['date']}-{rows[-1]['date']}-{rows[-1]['date']}.json"
    (root / name).write_text(json.dumps(data), encoding='utf-8')


with TemporaryDirectory() as directory:
    cache = Path(directory) / 'research-cache'
    cache.mkdir()
    write_cache(cache, '600000', 1, [(20, 2, 10), (11, 1, 11)])
    write_cache(cache, '000001', 2, [(8, 1, 8)])
    lab._configure(directory)
    before = lab.snapshot()
    bars = lab.load_bars('600000')
    lab.output.table(bars, 'bars')
    print(json.dumps(dict(before=before, after=lab.snapshot(), tables=lab.collected()['table'])))
