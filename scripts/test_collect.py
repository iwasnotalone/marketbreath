import json
import tempfile
import unittest
from pathlib import Path
import collect


class CollectionTests(unittest.TestCase):
    def rows(self):
        return [{'item': k, 'value': v} for k, v in {'上涨': 10, '下跌': 20, '平盘': 3, '停牌': 2, '统计日期': '2025-01-02 15:00:00'}.items()]

    def test_date_is_source_date_and_suspensions_excluded(self):
        result = collect.normalize(self.rows())
        self.assertEqual(result['date'], '2025-01-02')
        self.assertEqual(result['total'], 33)

    def test_missing_timestamp_and_invalid_counts_rejected(self):
        with self.assertRaises(ValueError):
            collect.normalize(self.rows()[:-1])
        for value in [-1, 1.5, float('nan')]:
            rows = self.rows()
            rows[0]['value'] = value
            with self.assertRaises(ValueError):
                collect.normalize(rows)

    def test_same_date_upsert_and_older_snapshot_rejected(self):
        original = collect.DATA
        try:
            with tempfile.TemporaryDirectory() as folder:
                collect.DATA = Path(folder)
                row = collect.normalize(self.rows())
                collect.persist(row)
                collect.persist({**row, 'up': 12, 'total': 35})
                saved = json.loads((collect.DATA / 'breadth.json').read_text(encoding='utf-8'))
                self.assertEqual(len(saved['records']), 1)
                self.assertEqual(saved['records'][0]['up'], 12)
                with self.assertRaises(ValueError):
                    collect.persist({**row, 'sourceTime': '2025-01-02T14:00:00+08:00'})
        finally:
            collect.DATA = original
