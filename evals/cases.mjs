import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkScriptSyntax } from '../server/modules/lab/lab.sandbox.mjs';
import { normaliseResult, parseRouting, parseScript } from '../server/modules/lab/lab.service.mjs';
import { checkContract } from '../contracts/validate.mjs';

const plan = {
  question: '比较成交额前两名的收益', universe: '沪深 A 股', period: '2026-12-01 至 2026-12-02',
  methodology: '比较前复权涨幅', outputs: ['收益表'], limits: ['短样本'],
  market: { symbols: [], turnoverTop: 2, start: '2026-12-01', end: '2026-12-02' }
};
function route(overrides) {
  const response = JSON.stringify({ kind: 'plan', plan: { ...plan, ...overrides } });
  return checkContract('plan', parseRouting(response).plan);
}
let fixture;
function market() {
  const python = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
  const script = fileURLToPath(new URL('./market_fixture.py', import.meta.url));
  return fixture ??= JSON.parse(execFileSync(python, ['-I', '-B', '-X', 'utf8', script],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }));
}

export const cases = [
  {
    id: 'limits', source: 'ac174b4', category: 'behavior',
    run() {
      assert.deepEqual(route({ outputs: '收益表', limits: '短样本' }), plan);
      assert.deepEqual(route({ limits: undefined }).limits, []);
      assert.throws(() => route({ limits: null }), { status: 502 });
    }
  },
  {
    id: 'plan-echo', source: '2472974', category: 'behavior',
    run() {
      assert.deepEqual(route({ confirmed: true, status: 'confirmed', confirmedAt: 'old',
        marketId: 'old', snapshotVersion: 'old', scriptHash: 'old' }), plan);
      assert.throws(() => route({ unknown: true }), { status: 502 });
    }
  },
  {
    id: 'coverage', source: '26bf26f', category: 'behavior',
    run() {
      const { before, after } = market();
      checkContract('snapshot', before);
      checkContract('snapshot', after);
      assert.deepEqual(before.symbols, {});
      assert.deepEqual(before.coverage.map(s => [s.symbol, s.rank, s.amount, s.last]),
        [['600000', 1, 2000, '2026-12-02'], ['000001', 2, 1000, '2026-12-01']]);
      assert.deepEqual(after.coverage, before.coverage);
      assert.deepEqual(Object.keys(after.symbols), ['600000']);
    }
  },
  {
    id: 'truncated-script', source: 'e3ddc34', category: 'behavior',
    async run() {
      await assert.rejects(checkScriptSyntax(parseScript('output.summary("unfinished')), /SyntaxError/);
      await checkScriptSyntax(parseScript('output.summary("complete")'));
    }
  },
  {
    id: 'adjusted-return', source: 'scripts/lab_runtime.py#_adjust', category: 'numeric',
    run() {
      const result = checkContract('result', normaliseResult(market()));
      const rows = result.tables[0].rows;
      assert.deepEqual(rows.map(row => [row.close, row.volume, row.valid]), [[10, 1000, true], [11, 1000, true]]);
      const actual = rows[1].close / rows[0].close - 1;
      assert.ok(Math.abs(actual - 0.1) < 1e-9, 'expected 0.1, actual ' + actual);
      return { actual, expected: 0.1, tolerance: 1e-9 };
    }
  },
  {
    id: 'result-truncation', source: 'server/lab.test.mjs', category: 'numeric',
    run() {
      const x = Array.from({ length: 1001 }, (_, i) => i);
      const result = checkContract('result', normaliseResult({
        tables: [{ rows: x.map(i => ({ i })) }], charts: [{ x, y: x.map(i => i * 2) }]
      }));
      const table = result.tables[0], series = result.charts[0];
      assert.equal(table.totalRows, 1001);
      assert.equal(table.rows.at(-1).i, 999);
      assert.equal(series.x.length, 600);
      assert.deepEqual(series.x, Array.from({ length: 600 }, (_, i) => Math.round(i * 1000 / 599)));
      assert.deepEqual(series.y, series.x.map(i => i * 2));
      assert.ok(result.warnings.some(w => w.includes('1000') && w.includes('1001')));
      assert.ok(result.warnings.some(w => w.includes('600')));
    }
  }
];
