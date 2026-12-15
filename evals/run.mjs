import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { cases } from './cases.mjs';
import { evaluate } from './score.mjs';

const { values } = parseArgs({ options: { baseline: { type: 'string' }, report: { type: 'string' } } });
const file = values.baseline ?? new URL('./baseline.json', import.meta.url);
const report = await evaluate(cases, JSON.parse(readFileSync(file, 'utf8')));
const json = JSON.stringify(report, null, 2);
if (values.report) {
  mkdirSync(dirname(values.report), { recursive: true });
  writeFileSync(values.report, json + '\n');
}
console.log(json);
if (!report.ok) process.exitCode = 1;
