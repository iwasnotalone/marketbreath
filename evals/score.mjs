import { ROUTING_PROMPT, SCRIPT_PROMPT, codeHash } from '../server/modules/lab/lab.service.mjs';

export async function evaluate(cases, baseline) {
  const prompts = { routing: codeHash(ROUTING_PROMPT), script: codeHash(SCRIPT_PROMPT) };
  const changedPrompts = Object.keys(prompts).filter(key => prompts[key] !== baseline.prompts[key]);
  const results = [];
  for (const { id, source, category, run } of cases) {
    try {
      results.push({ id, source, category, score: 1, metrics: await run() });
    } catch (error) {
      results.push({ id, source, category, score: 0, error: error.message.slice(0, 500) });
    }
  }
  const regressions = [];
  if (!baseline.results?.length) throw new Error('Empty baseline');
  for (const { id, score } of baseline.results) {
    if (!id || ![0, 1].includes(score)) throw new Error('Invalid baseline case');
    const current = results.find(row => row.id === id);
    if (!current || current.score < score) regressions.push(id);
  }
  const scores = {};
  for (const category of ['behavior', 'numeric', 'overall']) {
    const group = results.filter(row => category === 'overall' || row.category === category);
    scores[category] = group.length ? group.reduce((sum, row) => sum + row.score, 0) / group.length : null;
  }
  return { ok: !regressions.length && scores.overall === 1, prompts, changedPrompts, scores, regressions, results };
}
