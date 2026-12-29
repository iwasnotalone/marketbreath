import {z} from 'zod';
import {tool} from '@langchain/core/tools';
import {calculate} from '../../platform/python.mjs';
import {analysisPattern,mainBoardPattern} from '../../modules/research/stock-scope.ts';

const date=z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).refine(v=>Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v,'日期无效');
const dates={start:date,end:date};
const symbol=z.string().regex(analysisPattern,'仅支持沪深主板及创业板 A 股');
const specs={
  find_stock:{description:'按名称或六位代码查找股票。只返回匹配的代码和名称，不猜测代码。',schema:z.object({query:z.string().trim().min(1).max(40)}).strict()},
  get_stock_daily:{description:'通过 Python/AKShare 查询单股日线（最多一年），返回复权 OHLC、成交量、实际截止日期和来源。需要具体行情时调用，不用模型记忆补价格。',schema:z.object({symbol,...dates}).strict()},
  analyze_stock:{description:'查询个股行情并计算均线、ATR、量能和盘后条件计划，自动检查用户已启用的结构化规则。',schema:z.object({symbol,asOf:date}).strict()},
  get_market_context:{description:'读取已采集的中证全指日K线及沪深上涨/下跌家数。返回实际覆盖范围和缺失项；这不是实时接口，缺失日期不能推测或补零。',schema:z.object(dates).strict()},
  study_reversal:{description:'用 Python 对单股指定区间检验阴线/下跌日之后的表现，与无条件基准比较并按市场广度分组。返回样本数、次日涨幅、胜率区间，以及次日开盘买入、再下一交易日收盘退出的T+1价格观察；不是完整成交回测。',schema:z.object({symbol,...dates,condition:z.enum(['bearish_candle','down_day'])}).strict()},
  backtest_ma:{description:'运行已有单股均线交叉回测：只做多、次日开盘执行、T+1、费用和滑点。遇除权区间拒绝；仅支持沪深主板，不能当作任意策略回测。',schema:z.object({symbol:z.string().regex(mainBoardPattern),...dates,fast:z.number().int().min(2).max(60),slow:z.number().int().min(5).max(120)}).strict()}
};
export type ToolName = keyof typeof specs;
export type ToolArgs = z.infer<(typeof specs)[ToolName]['schema']>;
export interface ResearchTask {
  input: Record<string,unknown> & {capital?:number};
  [key:string]: unknown;
}
export type Progress = ((message:string)=>void) | null | undefined;
export interface ToolOptions {
  constraints?: {maxPositionPct?:number};
  compute?: (task:ResearchTask & {kind:'analysis'|'backtest'|'tool'},signal:AbortSignal,progress:Progress)=>Promise<unknown>;
}
function isToolName(name:string): name is ToolName {
  return Object.hasOwn(specs,name);
}
const entries=Object.entries(specs) as [ToolName,(typeof specs)[ToolName]][];
export const toolDefinitions=entries.map(([name,{description,schema}])=>({name,description,parameters:z.toJSONSchema(schema,{target:'draft-7'})}));
export function createResearchTools(run:(name:ToolName,args:ToolArgs)=>unknown){
  return entries.map(([name,{description,schema}])=>tool(
    async (args:ToolArgs)=>['',await run(name,args)],
    {name,description,schema,responseFormat:'content_and_artifact'}
  ));
}
export function validateTool(name:string,args:unknown):ToolArgs {
  if(!isToolName(name))throw new Error('工具未开放：'+String(name).slice(0,80));
  const parsed:ToolArgs=specs[name].schema.parse(args);
  checkBounds(name,parsed);
  return parsed;
}

function checkBounds(name:ToolName,parsed:ToolArgs){
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  if(('end' in parsed ? parsed.end : 'asOf' in parsed ? parsed.asOf : '')>today)throw new Error('查询日期不能在未来');
  if('start' in parsed &&(parsed.start>parsed.end||Date.parse(parsed.end)-Date.parse(parsed.start)>366*3*86400000))throw new Error('开始日期须不晚于结束日期，区间最多三年');
  if(name==='get_stock_daily'&&'start' in parsed&&Date.parse(parsed.end)-Date.parse(parsed.start)>366*86400000)throw new Error('日线明细最多一年，请缩短区间');
  if(name==='backtest_ma'&&'fast' in parsed&&parsed.fast>=parsed.slow)throw new Error('快线必须小于慢线');
}
export async function runResearchTool(
  task:ResearchTask,name:string,args:unknown,signal:AbortSignal,progress:Progress,
  {compute=calculate,constraints={}}:ToolOptions={}
){
  const parsed=validateTool(name,args);
  let result;
  if(name==='analyze_stock'){
    result=await compute({...task,kind:'analysis',input:{...task.input,...parsed}},signal,progress);
  }else if(name==='backtest_ma'){
    result=await compute({...task,kind:'backtest',input:{...parsed,capital:task.input.capital||100000,allocationPct:Math.min(20,constraints.maxPositionPct??20),commissionBps:3,stampTaxBps:5,slippageBps:10}},signal,progress);
  }else result=await compute({...task,kind:'tool',input:{tool:name,...parsed}},signal,progress);
  return result;
}
