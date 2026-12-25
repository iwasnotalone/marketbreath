import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { BreadthController } from './modules/breadth/breadth.controller.ts';
import { BreadthService } from './modules/breadth/breadth.service.ts';
import { BreadthModule } from './modules/breadth/breadth.module.ts';

const previous = process.env.DATA_DIR;
const request = globalThis.fetch;
let app, dir;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'breadth-'));
  process.env.DATA_DIR = dir;
  globalThis.fetch = async () => new Response(null, {status: 503});
  try {
    app = await NestFactory.createApplicationContext(BreadthModule, {logger: false, abortOnError: false});
    assert.ok(app.get(BreadthService) instanceof BreadthService);
  } finally { globalThis.fetch = request; }
});
after(async () => {
  await app?.close();
  if (previous === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = previous;
  if (dir) await rm(dir, {recursive:true, force:true});
});
const save = (file, data) => writeFile(join(dir, file + '.json'), JSON.stringify(data));
test('Nest health and intraday unavailable contract', async () => {
  const controller = app.get(BreadthController);
  assert.deepEqual(controller.health(), {status:'ok'});
  const calls = [];
  await controller.intraday({
    set(...args) { calls.push(args); return this; },
    status(code) { calls.push(code); return this; },
    json(body) { calls.push(body); },
  });
  assert.deepEqual(calls, [['Cache-Control','no-store'], 503, {error:'盘中快照暂不可用'}]);
});

async function fails(promise, status, error) {
  await assert.rejects(promise, e => e.getStatus() === status && e.getResponse().error === error);
}

test('period and index distinguish empty files, provider and invalid JSON', async () => {
  const service = app.get(BreadthService);
  assert.deepEqual(await service.period('month'), {schemaVersion:1, records:[]});
  await fails(service.index(), 503, '中证全指行情尚未采集');
  const data = {records:[{date:'2026-01-01'}], metadata:{provider:'other'}};
  await save('breadth-year', data);
  await fails(service.period('year'), 503, '非 AKShare 数据已禁用，请重新采集');
  data.metadata.provider = 'akshare';
  await save('csi-all-share', data);
  assert.deepEqual(await service.index(), data);
  await save('backfill-status', {done:true});
  assert.deepEqual(await service.backfill(), {done:true});
  for (const file of ['breadth-month','csi-all-share','backfill-status']) {
    await writeFile(join(dir, file + '.json'), '{');
  }
  await fails(service.period('month'), 500, '每日涨跌统计读取失败，未使用测试数据替代');
  await fails(service.index(), 500, '中证全指行情读取失败');
  await fails(service.backfill(), 500, '无法读取回补进度');
});

test('query validation and snapshot filtering before truncation', async () => {
  const service = app.get(BreadthService);
  for (const [query, message] of [
    [{days:['7']}, '无效的记录范围'], [{year:'1999'}, '无效的粒度或年份'],
    [{interval:'15'}, '无效的粒度或年份'], [{from:'bad'}, '无效的日期范围'],
    [{from:'2026-02-01',to:'2026-01-01'}, '开始日期不能晚于结束日期'],
  ]) await fails(service.breadth(query), 400, message);
  const records = Array.from({length:10}, (_, i) => ({date:`2026-01-${String(i+1).padStart(2,'0')}`}));
  await save('breadth', {records});
  const result = await service.breadth({days:'7', to:'2026-01-09'});
  assert.deepEqual(result.records, records.slice(2,9));
  assert.equal(result.totalRecords, 10);
  assert.equal(result.interval, 'snapshot');
  assert.ok(!('coverage' in result));
});

test('history rejects partial samples and reports coverage', async () => {
  const service = app.get(BreadthService);
  const query = {year:'2026', interval:'60', from:'2026-01-02'};
  assert.equal((await service.breadth(query)).coverage, null);
  const records = [{date:'2026-01-01'}, {date:'2026-01-02'}];
  const metadata = {requestedStocks:1, universeSize:2, failedStocks:['a'], emptyStocks:[]};
  await save('history-2026-60', {metadata, records});
  await fails(service.breadth(query), 503, '历史统计只有测试样本，完整性校验未通过，已禁止展示');
  metadata.requestedStocks = 2;
  await save('history-2026-60', {metadata, records});
  const result = await service.breadth(query);
  assert.deepEqual(result.records, records.slice(1));
  assert.equal(result.filteredRecords, 1);
  assert.equal(result.coverage.failedStocks, 1);
  assert.equal(result.coverage.emptyStocks, 0);
});

test('invalid breadth JSON returns the legacy 500 without substituting records', async context => {
  context.mock.method(console, 'error', () => {});
  await writeFile(join(dir, 'breadth.json'), '{');
  await fails(app.get(BreadthService).breadth({}), 500, '数据文件读取失败，请检查采集日志与文件格式');
});
