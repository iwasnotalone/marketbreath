import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../platform/config.mjs';
import { knowledgeSchema, uuid } from '../../platform/schemas.mjs';

export type Rule = ReturnType<typeof knowledgeSchema.parse>;
type Row = Record<string, unknown>;
type Result<T> = T | Promise<T>;
export abstract class KnowledgeRepository {
  abstract readonly indexed: boolean;
  abstract list(owner: string): Result<Row[]>;
  abstract detail(owner: string, id: string): Result<{base: Row; versions: Row[]} | null>;
  abstract change(owner: string, id: string, enabled: boolean | null): Result<{ok: boolean}>;
  abstract save(owner: string, body: Rule, trace?: string): Result<{baseId: string; versionId: string; number: number; task: unknown}>;
}

export class KnowledgeService {
  private readonly repo: KnowledgeRepository;
  constructor(repo: KnowledgeRepository) { this.repo = repo; }

  async list(owner: string) { return {bases: await this.repo.list(owner)}; }

  private validate(id: string, message: string) {
    if (this.repo.indexed) uuid.parse(id);
    else if (!uuid.safeParse(id).success) throw new AppError(message, 400);
  }

  async detail(owner: string, id: string) {
    this.validate(id, '方案编号无效');
    const detail = await this.repo.detail(owner, id);
    if (!detail) throw new AppError(this.repo.indexed ? '知识库不存在' : '规则方案不存在', 404);
    return detail;
  }

  change(owner: string, id: string, action: string, enabled: unknown) {
    this.validate(id, '操作无效');
    if (action === 'delete') return this.repo.change(owner, id, null);
    if (action !== 'state') throw new AppError('操作无效', this.repo.indexed ? 404 : 400);
    if (typeof enabled !== 'boolean') throw new AppError('enabled 必须是布尔值', 400);
    return this.repo.change(owner, id, enabled);
  }

  async save(owner: string, input: unknown, trace?: string) {
    const body = knowledgeSchema.parse(input);
    const saved = await this.repo.save(owner, body, trace);
    return this.repo.indexed ? saved : {...saved, indexing: 'unavailable', message: '规则已保存，尚未建立索引。'};
  }
}
Injectable()(KnowledgeService);
Inject(KnowledgeRepository)(KnowledgeService, undefined, 0);
