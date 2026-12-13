import { readFile } from 'node:fs/promises';
export async function readBreadth(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {schemaVersion:1, records:[]}; throw error; }
}
export function selectRecords(records, days) {
  if (!['7','30','90','all'].includes(days)) throw new Error('days 必须是 7、30、90 或 all');
  return days === 'all' ? records : records.slice(-Number(days));
}
