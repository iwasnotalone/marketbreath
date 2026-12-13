import copy
import unittest
from datetime import date,timedelta
from collect_month import build_month


class MonthTests(unittest.TestCase):
    def payload(self):
        days=[date(2026,11,10)+timedelta(days=i) for i in range(31)]
        records=[{'date':str(day),'up':4000,'down':1000,'flat':100,'total':5100} for day in days if day.weekday()<5]
        return {'metadata':{'source':'AKShare / 新浪','universeSize':5225,'requestedStocks':5225,
            'status':'complete','failedStocks':[],'successfulStocks':5225,'emptyStocks':[]},'records':records}

    def test_other_sources_and_small_samples_rejected(self):
        for changes in [{'source':'other-provider'},{'requestedStocks':5},{'failedStocks':['000001']},{'successfulStocks':4}]:
            payload=self.payload();payload['metadata'].update(changes)
            with self.assertRaises(ValueError):build_month([payload],'2026-11-10','2026-12-10')

    def test_coverage_and_exclusions_not_mislabeled_as_total_market(self):
        result=build_month([self.payload()],'2026-11-10','2026-12-10')
        self.assertEqual(result['metadata']['provider'],'akshare')
        self.assertEqual(result['records'][-1]['total'],5000)
        self.assertEqual(result['records'][-1]['covered'],5100)
        self.assertEqual(result['records'][-1]['excluded'],125)

    def test_mismatch_is_reported_not_overwritten(self):
        snapshot={'date':'2026-12-10','up':4362,'down':747}
        result=build_month([self.payload()],'2026-11-10','2026-12-10',snapshot)
        self.assertEqual(result['records'][-1]['up'],4000)
        self.assertFalse(result['metadata']['verification']['latestMatched'])
        self.assertEqual(result['metadata']['verification']['upDifference'],-362)

    def test_dates_and_truncation_validated(self):
        payload=self.payload()
        with self.assertRaises(ValueError):build_month([payload],'2026-11-10','2026-12-10',expected_dates=[])
        payload['records']=payload['records'][:1]
        with self.assertRaises(ValueError):build_month([payload],'2026-11-10','2026-12-10')

    def test_year_start_allows_short_complete_calendar_but_not_missing_dates(self):
        payload=self.payload();payload['records']=payload['records'][:2]
        dates={r['date'] for r in payload['records']}
        result=build_month([payload],'2026-11-10','2026-12-10',expected_dates=dates,minimum_days=1)
        self.assertEqual(len(result['records']),2)
        with self.assertRaises(ValueError):
            build_month([payload],'2026-11-10','2026-12-10',expected_dates=dates|{'2026-11-12'},minimum_days=1)
