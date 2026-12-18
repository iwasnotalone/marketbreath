import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// A green discovery run is insufficient: these exact business checks must execute.
const required = [
  'test_daily_feed.FeedTest.test_stale_or_future_stock_not_consumed',
  'test_daily_feed.FeedTest.test_1430_checks_quote_minute_not_completion_minute',
  'test_daily_follow.FollowTest.test_t_plus_one_dual_touch_and_asof',
  'test_daily_follow.FollowTest.test_intraday_repeated_scans_do_not_see_same_day_close',
];

function requireResults(result, names) {
  const output = result.stderr || '';
  assert.ifError(result.error);
  assert.equal(result.status, 0, output.slice(-1200));
  for (const name of names) {
    const method = name.split('.').at(-1);
    assert.ok(output.split(/\r?\n/).some(line => line.startsWith(method + ' (') && line.endsWith(' ... ok')), `missing or skipped: ${name}`);
  }
}

test('empty or skipped runs do not establish an invariant', () => {
  for (const stderr of ['', 'case (suite) ... skipped']) {
    assert.throws(() => requireResults({ status: 0, stderr }, ['suite.case']), /missing or skipped/);
  }
});

test('daily picks: quote cutoff, no future data, T+1 and no same-day close', () => {
  const run = spawnSync(process.env.PYTHON_BIN || 'python', ['-m', 'unittest', '-v', ...required], {
    cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8', timeout: 30000,
    env: { ...process.env, PYTHONUTF8: '1', PYTHON_COLORS: '0' },
  });
  requireResults(run, required);
});
