import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { planSchema } from '../server/modules/lab/lab.service.mjs';

const ajv = new Ajv({ allowUnionTypes: true, allErrors: true });
ajv.addFormat('date', value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
});
const validators = new Map(['plan', 'snapshot', 'result'].map(kind => {
  const file = new URL('./' + kind + '.schema.json', import.meta.url);
  return [kind, ajv.compile(JSON.parse(readFileSync(file, 'utf8')))];
}));

export function checkContract(kind, value) {
  const validate = validators.get(kind);
  if (!validate) throw new Error('未知契约 ' + kind);
  if (!validate(value)) throw new Error(ajv.errorsText(validate.errors, { dataVar: kind }));
  // Draft 7 cannot compare sibling values or enforce the 640-day span.
  if (kind === 'plan') planSchema.parse(value);
  if (kind === 'result') {
    for (const table of value.tables) {
      if (table.rows.length !== Math.min(table.totalRows, 1000)) throw new Error('totalRows 与行数不符');
    }
    for (const chart of value.charts) {
      for (const series of chart.series ?? [chart]) {
        if (series.x.length !== series.y.length) throw new Error('图表 x/y 长度不符');
      }
    }
  }
  return value;
}
