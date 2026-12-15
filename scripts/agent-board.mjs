import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderBoard } from './agent-board-view.mjs';

function readJournal(file, warnings) {
  if (!existsSync(file)) return [];
  const entries = [];
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    try {
      const entry = JSON.parse(line.trim());
      if (!entry?.id) throw Error();
      entries.push(entry);
    } catch {
      warnings.push(file + ' 第 ' + (i + 1) + ' 行无法读取');
    }
  });
  return entries;
}

function rate(file, [id, score, ...args]) {
  const rating = { id, at: new Date().toISOString(), score: Number(score) };
  const feedback = [];
  while (args.length) {
    const word = args.shift();
    if (!word.startsWith('--')) {
      feedback.push(word);
      continue;
    }
    const field = word === '--cost-usd' ? 'costUsd' : word === '--tokens' ? 'tokens' : null;
    const value = args.shift();
    if (!field || field in rating || !/^\d+(\.\d+)?$/.test(value) || !Number.isFinite(Number(value))
        || (field === 'tokens' && !Number.isSafeInteger(Number(value)))) {
      throw Error('invalid rating option ' + word);
    }
    rating[field] = Number(value);
  }
  rating.feedback = feedback.join(' ').trim();
  if (!/^[1-5]$/.test(score) || !rating.feedback) {
    throw Error('rate ID 1-5 "反馈" [--tokens N] [--cost-usd N]');
  }
  appendFileSync(file, JSON.stringify(rating) + '\n');
  console.log(JSON.stringify(rating));
}

function summarize(tasks) {
  const stats = field => {
    const values = tasks.map(t => t[field]).filter(Number.isFinite);
    const sum = values.reduce((a, b) => a + b, 0);
    const total = field === 'costUsd' ? Number(sum.toPrecision(15)) : sum;
    return { recorded: values.length, total: values.length ? total : null };
  };
  const scores = stats('score');
  return {
    total: tasks.length,
    byStatus: Object.fromEntries(Object.entries(Object.groupBy(tasks, t => t.status))
      .map(([status, rows]) => [status, rows.length])),
    retries: tasks.reduce((sum, t) => sum + Math.max(0, (t.attempts ?? 0) - 1), 0),
    rated: scores.recorded,
    averageScore: scores.recorded ? scores.total / scores.recorded : null,
    tokens: stats('tokens'),
    costUsd: stats('costUsd'),
  };
}

export function boardReport(runtime, tasks) {
  const warnings = [];
  const journal = name => Map.groupBy(readJournal(join(runtime, name + '.jsonl'), warnings), e => e.id);
  const events = journal('events');
  const ratings = journal('ratings');
  const rows = tasks.map(task => {
    const history = events.get(task.id) ?? [];
    const feedback = ratings.get(task.id) ?? [];
    const start = history.find(e => e.status === 'RUNNING')?.at;
    const finish = history.findLast(e => e.status === 'DONE')?.at;
    const elapsed = Date.parse(finish) - Date.parse(start);
    // Keep environment variables and arbitrary task extension fields out of the snapshot.
    const { id, title, status, objective, role, dependencies, writeScope, acceptance, attempts,
      createdAt, updatedAt, blockedReason, lastError, developer, report, review, qa, verification,
      integratedHead } = task;
    return {
      id, title, status, objective, role, dependencies, writeScope, acceptance, attempts,
      createdAt, updatedAt, blockedReason, lastError, developer, branch: task.workspace?.branch,
      head: report?.head, handoff: report?.note, review, qa, verification, integratedHead,
      elapsedMs: status === 'DONE' && elapsed >= 0 ? elapsed : null,
      events: history.map(({ at, type, from, status, attempt, note, verification }) =>
        ({ at, type, from, status, attempt, note, verification })),
      ratings: feedback, score: feedback.at(-1)?.score ?? null,
      tokens: feedback.findLast(r => Number.isFinite(r.tokens))?.tokens ?? null,
      costUsd: feedback.findLast(r => Number.isFinite(r.costUsd))?.costUsd ?? null,
    };
  });
  return { generatedAt: new Date().toISOString(), warnings, summary: summarize(rows), tasks: rows };
}

export function boardCommand(command, args, { runtime, tasks }) {
  const [id] = args;
  if ((command === 'dashboard' && args.length) || (command === 'report' && args.length > 1))
    throw Error('dashboard | report [ID]');
  if (id !== undefined || command === 'rate') {
    tasks = tasks.filter(task => task.id === id);
    if (!tasks.length) throw Error('unknown task ' + id);
  }
  if (command === 'rate') return rate(join(runtime, 'ratings.jsonl'), args);
  const report = boardReport(runtime, tasks);
  if (command === 'report') return console.log(JSON.stringify(report, null, 2));
  if (command !== 'dashboard') throw Error('unknown command ' + command);
  const file = join(runtime, 'dashboard.html');
  writeFileSync(file, renderBoard(report));
  console.log(file);
}
