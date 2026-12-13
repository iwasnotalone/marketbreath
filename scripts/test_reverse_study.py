import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from datetime import date, timedelta


class ReverseStudyTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.cache = self.root / 'research-cache'
        self.cache.mkdir()
        days = [date(2020, 1, 1) + timedelta(days=i) for i in range(300)]
        self.rows = [dict(date=str(day), signalClose=100, signalHigh=110, signalLow=90,
                          volume=1000.0, close=50) for day in days if day.weekday() < 5]
        self.case = dict(symbol='000001', date=self.rows[160]['date'])
        self.request = dict(cases=[self.case], horizon=5, threshold=5)

    def save(self, label='a', symbol='000001', rows=None, prefix=None, stamp=100):
        path = self.cache / f'{prefix or symbol}-{label}.json'
        path.write_text(json.dumps(dict(symbol=symbol, name=label, source='test',
                                        rows=self.rows if rows is None else rows)), encoding='utf8')
        os.utime(path, (stamp, stamp))

    def run_worker(self, **changes):
        result = subprocess.run([sys.executable, '-B', str(Path(__file__).with_name('reverse_study.py'))],
                                input=json.dumps({**self.request, **changes}).encode(), capture_output=True,
                                env=dict(os.environ, DATA_DIR=str(self.root), REVERSE_STUDY_OFFLINE='1'), timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_latest_complete_exact_cache_and_nth_valid_close(self):
        self.rows[161]['volume'] = 0
        self.rows[166]['signalClose'] = 105
        self.save('old', stamp=50)
        self.save('valid')
        self.save('short', rows=self.rows[:166], stamp=200)
        self.save('wrong', symbol='600519', prefix='000001', stamp=300)
        self.save('prefix', prefix='0000012', stamp=400)
        data = self.run_worker()
        sample, = data['samples']
        self.assertEqual(sample['name'], 'valid')
        self.assertEqual(sample['endDate'], self.rows[166]['date'])
        self.assertEqual(sample['returnPct'], 5)
        self.assertTrue(sample['hit'])
        self.assertTrue(data['controls'])
        self.assertEqual(len(data['features']), len(sample['features']))
        for feature, value in zip(data['features'], sample['features']):
            self.assertEqual(feature['mean'], value)
            self.assertIsNone(feature['hitMean'])
            self.assertEqual(feature['missMean'], value)

    def test_nearest_match_selected_before_outcomes(self):
        self.rows[80]['volume'] = self.rows[160]['volume'] = 2000
        self.rows[85]['signalClose'] = 106
        self.save()
        data = self.run_worker()
        self.assertEqual(data['controls'][0]['date'], self.rows[80]['date'])
        self.assertEqual(data['samples'][0]['features'], [0, 0, 20, 2, 0])
        self.assertEqual(data['features'][3]['hitMean'], 2)
        self.assertEqual(data['features'][3]['missMean'], 1)
        self.rows[165]['signalClose'] = 109
        self.save()
        changed = self.run_worker(threshold=0)
        self.assertEqual(changed['samples'][0]['features'], data['samples'][0]['features'])
        self.assertEqual([c['date'] for c in changed['controls']], [c['date'] for c in data['controls']])
        self.assertTrue(all(f['missMean'] is None for f in changed['features']))

    def test_global_cutoff_and_nonoverlap(self):
        self.save()
        self.save(symbol='600519')
        earlier = dict(symbol='600519', date=self.rows[130]['date'])
        data = self.run_worker(cases=[self.case, earlier], horizon=10)
        self.assertEqual({c['symbol'] for c in data['controls']}, {'000001', '600519'})
        previous = ''
        for row in sorted(data['controls'], key=lambda x: x['date']):
            self.assertLess(previous, row['date'])
            self.assertLess(row['endDate'], earlier['date'])
            previous = row['endDate']

    def test_reject_whole_batch_and_bad_parameters(self):
        self.save()
        for changes in [dict(cases=[]), dict(cases=[self.case] * 2), dict(threshold=True), dict(threshold=51),
                        dict(horizon=1), dict(cases=[self.case, dict(self.case, symbol='600519')]),
                        dict(cases=[dict(self.case, date='2020-02-31')]), dict(cases=[dict(self.case, date='2099-01-01')]),
                        dict(cases=[dict(self.case, date=self.rows[-1]['date'])])]:
            with self.subTest(changes=changes):
                self.assertEqual(set(self.run_worker(**changes)), {'error'})

    def test_corrupt_cache_and_duplicate_days_rejected(self):
        self.save(rows=self.rows + self.rows[-1:])
        self.assertIn('error', self.run_worker())
        self.rows[80]['volume'] = float('nan')
        self.save()
        self.assertIn('error', self.run_worker())

    def test_weekend_not_a_trading_day(self):
        self.rows[162]['date'] = '2020-08-15'
        self.save()
        self.assertIn('error', self.run_worker(cases=[dict(self.case, date='2020-08-15')]))
