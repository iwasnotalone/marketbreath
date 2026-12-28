import {z} from 'zod';
import {aiRunConfigSchema} from '../strategy/ai-strategy-spec.ts';
import {compileStrategy} from '../strategy/ai-strategy-compiler.ts';
import {getAiVersion} from '../strategy/ai.service.ts';

export async function resolveAiSnapshot(body:unknown,owner:string){
  if(!body || typeof body!=='object' || !('strategyType' in body) || body.strategyType!=='ai')return body;
  try{
    const {strategyType,aiVersionId,...options}=body as Record<string,unknown>;
    const version=await getAiVersion(z.string().uuid().parse(aiVersionId),owner);
    if(!version)throw Object.assign(new Error('策略版本不存在'),{status:404});
    const config=aiRunConfigSchema.parse(options);
    const {spec,codeHash,compilerVersion}=compileStrategy(version.spec);
    if(codeHash!==version.codeHash)throw Object.assign(new Error('策略编译器已升级，请重新保存一个版本再回测'),{status:409});
    return {...config,strategyType,aiVersionId,symbol:spec.symbol,spec,codeHash,compilerVersion};
  }catch(error){
    if(error instanceof Error && 'status' in error && error.status)throw error;
    const message=error instanceof z.ZodError?error.issues.map(x=>x.message).join('；'):error instanceof Error?error.message:String(error);
    throw Object.assign(new Error(message),{status:400});
  }
}
