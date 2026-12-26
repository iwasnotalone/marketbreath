import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {aiSpecSchema} from './ai-strategy-spec.ts';
export const compilerVersion='akquant-dsl-5';
const template=readFileSync(new URL('../../../scripts/ai_strategy_template.py',import.meta.url),'utf8');
export function compileStrategy(input: unknown){
  const spec=aiSpecSchema.parse(input);
  if(spec.unresolved.length)throw Object.assign(new Error('请先解决待补充条件：'+spec.unresolved.join('；')),{status:400});
  const explanation='# Strategy rules (the executable configuration below is identical):\n'+JSON.stringify(spec,null,2).split('\n').map(line=>'# '+line).join('\n')+'\n\n';
  const code=explanation+template.replace('__SPEC_BASE64__',Buffer.from(JSON.stringify(spec)).toString('base64'));
  return {spec,code,codeHash:createHash('sha256').update(code).digest('hex'),compilerVersion};
}
