import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { billing } from './ledger.service.ts';
import { settingsSchema } from './policy.ts';
import { assert } from '../../platform/config.mjs';
import { modelOptions } from '../research/chat-models.ts';
import { BillingRepository, type Client } from './billing.repository.ts';

const uuid = z.string().uuid();
const credits = z.number().int().min(0).max(100000);
const quota = z.object({dailyCredits: credits.nullable(), disabled: z.boolean(), addCredits: credits});
const review = z.object({costCny: z.number().min(0).max(100000), note: z.string().trim().min(1).max(1000)});

export class BillingService {
  private readonly repo: BillingRepository;
  constructor(repo: BillingRepository) { this.repo = repo; }

  summary(owner: string) { return billing.summary(owner); }

  async overview(query: Record<string, unknown>) {
    const page = Math.max(1, Math.min(10000, parseInt(String(query.page)) || 1));
    const owner = query.owner ? uuid.parse(query.owner) : null;
    const [config, data] = await Promise.all([billing.settings(), this.repo.overview(owner, page)]);
    return {config, models: modelOptions().map(({id, model}) => ({id, model})), ...data};
  }

  async settings(admin: string, input: unknown) {
    const config = settingsSchema.parse(input);
    await billing.locked(async (c: Client) => {
      await this.repo.settings(c, admin, await billing.settings(c), config);
    });
    return {ok: true};
  }

  async updateUser(admin: string, target: unknown, input: unknown) {
    const id = uuid.parse(target), change = quota.parse(input);
    await billing.locked(async (c: Client) => {
      assert(await this.repo.userExists(c, id), '用户不存在', 404);
      const before = await billing.account(c, id);
      await this.repo.quota(c, id, change);
      await this.repo.audit(c, admin, id, 'quota', {before, change});
    });
    return {ok: true};
  }

  async reconcile(admin: string, target: unknown, input: unknown) {
    const id = uuid.parse(target), body = review.parse(input);
    await billing.locked(async (c: Client) => {
      const budget = await this.repo.budget(c, id);
      assert(budget?.status === 'review', '该任务不在待核对状态', 409);
      const known = await this.repo.confirmedCost(c, id);
      const total = Math.round(body.costCny * 1e6);
      assert(total >= known, '核对总成本不能小于已确认的用量成本');
      const calls = await this.repo.pending(c, id);
      assert(calls.length, '没有待核对调用', 409);
      for (const [index, call] of calls.entries()) {
        await this.repo.complete(c, call.id, index === 0 ? total - known : 0);
      }
      await this.repo.audit(c, admin, budget.owner_id, 'reconcile', {budgetId: id, ...body});
      await billing.settleIn(c, id);
    });
    return {ok: true};
  }
}
Injectable()(BillingService);
Inject(BillingRepository)(BillingService, undefined, 0);
