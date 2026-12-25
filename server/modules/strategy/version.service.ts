import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {modelConfig} from '../../chat-models.mjs';
import {aiSpecSchema} from '../../ai-strategy-spec.mjs';
import {compileStrategy} from '../../ai-strategy-compiler.mjs';
import type {VersionRepository} from './version.repository.ts';

const request=z.object({
  spec:aiSpecSchema,
  description:z.string().max(6000),
  parentId:z.string().uuid().nullable().optional(),
  modelProvider:z.enum(['deepseek','chatgpt']),
}).strict();

export function createVersionService(repository: VersionRepository) {
  return {
    get:repository.get,
    list:repository.list,
    async create(input: unknown, owner: string) {
      const body=request.parse(input);
      const parentId=body.parentId ?? null;
      if (parentId && !await repository.get(parentId,owner)) return null;
      const compiled=compileStrategy(body.spec);
      const id=randomUUID(), createdAt=new Date().toISOString();
      const payload={...compiled,description:body.description,modelProvider:body.modelProvider,model:modelConfig(body.modelProvider).model};
      await repository.insert(owner,{id,parentId,payload,createdAt});
      return {...payload,id,parentId,createdAt};
    },
  };
}
