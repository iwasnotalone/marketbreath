import {z} from 'zod';
import {meteredAnswer} from '../../platform/billing.mjs';
import {modelConfig} from '../../chat-models.mjs';
import {aiSpecSchema,aiStrategyPrompt} from './ai-strategy-spec.ts';
import {compileStrategy} from './ai-strategy-compiler.ts';
import {chatStrategyPrompt} from '../../strategy-guidance.mjs';
import {artifactId,readBundle,getVersionRepository} from './ai.repository.ts';
import {createVersionService} from './version.service.ts';

type VersionService = ReturnType<typeof createVersionService>;
let versionsPromise: VersionService | null = null;
async function getVersions(): Promise<VersionService> {
  return versionsPromise ??= createVersionService(await getVersionRepository());
}

// The shared repository flattens the stored compiler payload into the version row.
type StoredVersion = Record<string, unknown> & ReturnType<typeof compileStrategy>;
export async function getAiVersion(id: string, owner: string) {
  const version = await (await getVersions()).get(id, owner);
  return version as StoredVersion | null;
}

const busy = new Set<string>();
const failure = (status: number, message: string) => Object.assign(new Error(message), { status });

export class AiStrategyService {
  async list(owner: string) {
    return (await getVersions()).list(owner);
  }
  preview(input: unknown) {
    const spec = aiSpecSchema.parse(input);
    return { spec, ...(!spec.unresolved.length ? compileStrategy(spec) : {}) };
  }
  async create(input: unknown, owner: string) {
    const version = await (await getVersions()).create(input, owner);
    if (!version) throw failure(404, '原策略版本不存在');
    return version;
  }
  async version(id: unknown, owner: string) {
    const version = await getAiVersion(z.string().uuid().parse(id), owner);
    if (!version) throw failure(404, '策略版本不存在');
    return version;
  }
  async bundle(input: unknown, owner: string) {
    const id = z.string().uuid().parse(input);
    const artifact = z.string().uuid().safeParse(await artifactId(id, owner));
    if (!artifact.success) throw failure(404, '回测文件不存在');
    try { return { id, content: await readBundle(artifact.data) }; }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw failure(404, '回测文件已移除');
      throw error;
    }
  }
  async draft(input: unknown, owner: string, disconnect: AbortSignal) {
    const isChat = input !== null && typeof input === 'object' && 'chat' in input && input.chat === true;
    const { chat, ...body } = z.object({
      chat: z.boolean().optional(), description: z.string().trim().min(isChat ? 1 : 5).max(6000),
      modelProvider: z.enum(['deepseek', 'chatgpt']), previousSpec: aiSpecSchema.optional(),
    }).strict().parse(input);
    if (busy.has(owner)) throw failure(409, '策略正在生成，请稍候');
    busy.add(owner);
    try {
      const signal = AbortSignal.any([disconnect, AbortSignal.timeout(120000)]);
      const generate = async () => {
        const response = await meteredAnswer(owner, 'strategy', body.modelProvider, [
          { role: 'system', content: chat ? chatStrategyPrompt : aiStrategyPrompt },
          { role: 'user', content: JSON.stringify(body) },
        ], signal, async () => {});
        return response.value;
      };
      if (chat) {
        const { getDraftService } = await import('../../draft-service.ts');
        const service = await getDraftService();
        return await service.execute({ body, generate, signal });
      }
      const value = await generate();
      let spec;
      try { spec = aiSpecSchema.parse(JSON.parse(value.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''))); }
      catch (error) {
        const detail = error instanceof z.ZodError ? '：' + error.issues.slice(0, 4).map(x => `${x.path.join('.') || 'spec'} ${x.message}`).join('；') : '';
        throw failure(502, '模型返回的规则格式无效，请重试；未保存或运行任何代码' + detail);
      }
      return { spec, model: modelConfig(body.modelProvider).model, ...(!spec.unresolved.length ? compileStrategy(spec) : {}) };
    } finally { busy.delete(owner); }
  }
}
