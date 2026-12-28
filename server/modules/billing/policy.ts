import {z} from 'zod';

export const DEFAULT_DAILY_CREDITS = 10;

const rate=z.object({model:z.string().min(1).max(100),input:z.number().min(0).max(100000),output:z.number().min(0).max(100000),cached:z.number().min(0).max(100000)});
export const settingsSchema=z.object({
  mode:z.enum(['requests','cost']).default('requests'),
  globalDailyTasks:z.number().int().min(0).max(100000).default(500),
  dailyCredits:z.number().int().min(0).max(100000).default(DEFAULT_DAILY_CREDITS),taskCredits:z.number().int().min(1).max(100000),
  globalDailyCny:z.number().min(0).max(1000000),creditsPerCny:z.number().int().min(1).max(100000),
  maxCalls:z.number().int().min(1).max(7),maxOutputTokens:z.number().int().min(128).max(8000),
  maxLabScriptTokens:z.number().int().min(128).max(8000).optional(),
  maxInputBytes:z.number().int().min(1000).max(300000),timeoutSeconds:z.number().int().min(30).max(600),
  backtestsPerDay:z.number().int().min(0).max(1000),rates:z.object({deepseek:rate.optional(),chatgpt:rate.optional()})
});
export type Settings=z.infer<typeof settingsSchema>;
export type Provider=keyof Settings['rates'];
type Price=z.infer<typeof rate>;
export type Snapshot=Settings & {unlimited:boolean} & (
  {mode:'requests';price?:Price} | {mode:'cost';price:Price}
);
export type Tokens={input:number;output:number;cached:number};

function field(value:unknown,key:string):unknown {
  return value && typeof value==='object' ? Reflect.get(value,key) : undefined;
}
function count(value:unknown):value is number {
  return typeof value==='number' && Number.isSafeInteger(value) && value>=0;
}
export function normalizeUsage(u:unknown):Tokens|null {
  const input=field(u,'input_tokens')??field(u,'prompt_tokens');
  const output=field(u,'output_tokens')??field(u,'completion_tokens');
  const cached=field(field(u,'input_tokens_details'),'cached_tokens')??field(field(u,'prompt_tokens_details'),'cached_tokens')
    ??field(field(u,'input_token_details'),'cache_read')??field(u,'prompt_cache_hit_tokens')??0;
  if(!count(input)||!count(output)||!count(cached)||cached>input)return null;
  return {input,output,cached};
}
export function usageCost(usage:Tokens,price:Tokens){
  return Math.ceil((usage.input-usage.cached)*price.input+usage.cached*price.cached+usage.output*price.output);
}
export function estimate(policy:Snapshot,current:Settings,kind:string,bytes:number){
  const limit=(p:Settings)=>kind==='lab_script'?(p.maxLabScriptTokens??p.maxOutputTokens):p.maxOutputTokens;
  const output=Math.min(limit(policy),limit(current));
  // Conservative UTF-8 input allowance, never reported as actual usage.
  const estimated=policy.mode==='requests'?0:Math.ceil((bytes+4096)*Math.max(policy.price.input,policy.price.cached)+output*policy.price.output);
  return {output,estimated};
}
export function charge(policy:Snapshot,usage:unknown,error:unknown){
  const normalized=normalizeUsage(usage),rejected=field(error,'definitive')===true;
  const status=normalized?'completed':rejected?'rejected':'unknown';
  const cost=policy.mode==='requests'?0:normalized?usageCost(normalized,policy.price):rejected?0:null;
  return {status,cost,usage,normalized};
}
