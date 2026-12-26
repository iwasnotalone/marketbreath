import { Inject, Injectable } from '@nestjs/common';
import { assert } from '../../platform/config.mjs';
import { isWellFormed } from './memory.types.ts';
import type { MemoryDocument } from './memory.types.ts';
import { MemoryRepository } from './memory.repository.ts';

export class MemoryService {
  private readonly repository: MemoryRepository;
  constructor(repository: MemoryRepository) { this.repository = repository; }

  read(owner: string): Promise<MemoryDocument> { return this.repository.read(owner); }

  async save(owner: string, text: unknown): Promise<MemoryDocument> {
    const value = typeof text === 'string' ? text.trim() : '';
    assert(value && !value.includes('\0') && isWellFormed(value) && [...value].length <= 500, '长期记忆须为 1–500 字');
    return this.repository.upsert(owner, value);
  }

  clear(owner: string): Promise<MemoryDocument> { return this.repository.clear(owner); }
}
Inject(MemoryRepository)(MemoryService, undefined, 0);
Injectable()(MemoryService);
