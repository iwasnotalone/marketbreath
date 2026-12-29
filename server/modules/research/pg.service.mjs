import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { jobView } from '../../platform/store.mjs';
import { assert, terminal, rerankMethod } from '../../platform/config.mjs';
import { uuid, chatSchema } from '../../platform/schemas.mjs';
import { modelOptions, modelConfig } from '../../chat-models.mjs';
import { resolveStock } from '../../chat-context.mjs';
import { marketDataForJob } from '../../backtest-market-data.mjs';
import { PgResearchRepository } from './pg.repository.mjs';

const conversationView = c => c ? {
  id: c.id, title: c.title, context: c.context, createdAt: c.created_at, updatedAt: c.updated_at,
} : null;

function older(a, b) {
  const [x, y] = a.split('-').map(BigInt), [u, v] = b.split('-').map(BigInt);
  return x < u || (x === u && y < v);
}

export class PgResearchService {
  constructor(repo) { this.repo = repo; }
  async readiness() {
    const [pg, redis] = await Promise.allSettled([this.repo.postgresReady(), this.repo.redisReady()]);
    const ready = pg.status === 'fulfilled' && redis.status === 'fulfilled';
    return { status: ready ? 'ready' : 'unavailable', postgres: pg.status, redis: redis.status };
  }
  async checkWrite(owner) {
    assert(await this.repo.limit('write:' + owner, 30, 60), '提交过于频繁，请稍后重试', 429);
  }
  capabilities() {
    return {
      researchMemory: true, recall: true, answerRating: true, models: modelOptions(), stack: 'postgres',
      knowledge: true, knowledgeIndexing: true, retrievalMethod: 'keyword', rerankMethod,
      embeddingModel: process.env.EMBEDDING_MODEL || 'Xenova/bge-small-zh-v1.5',
      modelConfigured: Boolean(process.env.DEEPSEEK_API_KEY), model: modelConfig().model,
      provider: 'DeepSeek', dataSource: 'AKShare', mode: 'after-close',
    };
  }
  stats(owner) { return this.repo.stats(owner); }
  async conversations(owner) {
    return { conversations: (await this.repo.conversations(owner)).map(conversationView) };
  }
  async ownedConversation(owner, id) {
    const c = await this.repo.conversation(id);
    assert(!c || c.owner_id === owner, '会话不存在', 404);
    return c;
  }
  async conversation(owner, id) {
    uuid.parse(id);
    const c = await this.ownedConversation(owner, id);
    return { conversation: conversationView(c), jobs: (await this.repo.history(owner, id)).map(jobView) };
  }
  async jobs(owner, kind) {
    assert(['analysis', 'backtest', 'index'].includes(kind), '任务类型无效');
    return { jobs: (await this.repo.jobs(owner, kind)).map(jobView) };
  }
  async task(owner, id) {
    uuid.parse(id);
    const task = await this.repo.tasks.get(id, owner);
    assert(task, '任务不存在', 404);
    return task;
  }
  async job(owner, id) { return jobView(await this.task(owner, id)); }
  async rating(owner, id, method, body) {
    const task = await this.task(owner, id);
    assert(task.kind === 'analysis' && task.status === 'completed', '只能评价已完成的研究回答', 409);
    if (method === 'DELETE') {
      await this.repo.removeRating(task.id, owner);
      return { rating: null };
    }
    if (method !== 'PUT') return { rating: await this.repo.rating(task.id, owner) };
    const { useful, toolsOk = null } = body ?? {};
    assert(typeof useful === 'boolean' && (toolsOk === null || typeof toolsOk === 'boolean') &&
      Object.keys(body).every(k => ['useful', 'toolsOk'].includes(k)), '无效评价');
    const calls = task.result?.toolCalls;
    assert(toolsOk === null || (Array.isArray(calls) && calls.length > 0), '本次没有工具调用');
    const rating = await this.repo.saveRating(task.id, owner, useful, toolsOk);
    assert(rating, '回答不存在', 404);
    return { rating };
  }
  async remove(owner, id) {
    const task = await this.task(owner, id);
    await this.repo.tasks.deleteBacktest(task.id, owner);
    return { ok: true };
  }
  async marketData(owner, id) { return marketDataForJob(await this.task(owner, id)); }
  async debug(owner, id) {
    const task = await this.task(owner, id);
    return { task: jobView(task), ...await this.repo.debug(task.id) };
  }
  async cancel(owner, id) {
    const task = await this.task(owner, id);
    await this.repo.tasks.cancel(task.id, owner);
    return { ok: true };
  }
  async retry(owner, id, body) {
    const old = await this.task(owner, id);
    assert(['failed', 'cancelled', 'needs_review'].includes(old.status), '该任务不可重试', 409);
    if (old.status === 'needs_review') assert(body?.acknowledgeCost === true, '上次模型调用可能已计费，请确认后重试', 409);
    if (old.kind === 'index') {
      const v = await this.repo.version(old.input.versionId, owner);
      assert(v, '规则版本不存在', 404);
      return (await this.repo.tasks.saveKnowledge(owner, {
        baseId: v.base_id, title: v.title, content: v.content, constraints: v.constraints, fileRef: v.file_ref,
      })).task;
    }
    return jobView(await this.repo.tasks.submit(owner, old.kind, old.input.request || old.input, randomUUID()));
  }
  async submit(owner, data, key, traceId) {
    const body = chatSchema.parse(data);
    const saved = (await this.ownedConversation(owner, body.conversationId))?.context || {};
    const resolution = resolveStock(body.question, body.symbol || saved.symbol, await this.repo.universe());
    const input = {
      ...body, modelProvider: body.modelProvider || saved.modelProvider || 'deepseek',
      asOf: body.asOf || saved.asOf || new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(new Date()),
      capital: body.capital ?? saved.capital ?? 100000, riskPct: body.riskPct ?? saved.riskPct ?? 0.5,
      baseId: null, autoRules: true, ...resolution, agentTools: true, clarification: null,
    };
    assert(!key || key.length <= 100, '幂等键过长');
    return jobView(await this.repo.tasks.submit(owner, 'analysis', input, key, traceId));
  }
  // Each connection owns its cursor. Recheck session and ownership on every poll.
  async *events(owner, id, lastId, authorized) {
    let cursor = /^\d+-\d+$/.test(lastId) ? lastId : '0-0';
    let unavailable = false;
    while (await authorized()) {
      const task = await this.repo.tasks.get(id, owner);
      if (!task) return;
      const payload = { job: jobView(task) };
      const key = 'events:' + task.id;
      try {
        const client = await this.repo.cache();
        const first = await client.xRange(key, '-', '+', { COUNT: 1 });
        if (cursor !== '0-0' && (!first.length || older(cursor, first[0].id))) {
          yield { data: JSON.stringify({ type: 'snapshot', payload }) };
          cursor = '0-0';
        }
        const entries = await client.xRange(key, '(' + cursor, '+', { COUNT: 2000 });
        for (const entry of entries) {
          yield { id: entry.id, data: entry.message.data };
          cursor = entry.id;
        }
        unavailable = false;
      } catch {
        if (!unavailable) yield { data: JSON.stringify({ type: 'snapshot', payload: {
          ...payload, message: '流式服务暂不可用，任务状态仍可查询',
        } }) };
        unavailable = true;
      }
      if (terminal(task.status)) {
        yield { data: JSON.stringify({ type: task.status, payload }) };
        return;
      }
      yield { heartbeat: true };
    }
  }
}
Injectable()(PgResearchService);
Inject(PgResearchRepository)(PgResearchService, undefined, 0);
