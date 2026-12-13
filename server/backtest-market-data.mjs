import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
export async function marketDataForJob(job){
  if(job?.kind!=='backtest'||job.status!=='completed'||!job.result?.period){const e=Error('回测尚未完成');e.status=409;throw e;}
  if(job.result.marketData)return job.result.marketData;
  const {symbol,dataVersion,period}=job.result;
  if(!/^\d{6}$/.test(symbol)||!dataVersion){const e=Error('该历史记录没有可核对的数据版本');e.status=404;throw e;}
  const directory=path.join(process.env.DATA_DIR||path.resolve('data'),'research-cache');
  const files=(await readdir(directory)).filter(f=>f.startsWith(symbol+'-')&&f.endsWith('.json')).sort().reverse();
  for(const file of files){
    let data;try{data=JSON.parse(await readFile(path.join(directory,file),'utf8'));}catch{continue;}
    if(data.dataVersion!==dataVersion)continue;
    return {source:data.source,dataVersion,collectedAt:data.collectedAt,requestedStart:job.input.start,requestedEnd:job.input.end,
      rows:data.rows.filter(r=>r.date>=period.first&&r.date<=period.last).map(({date,open,high,low,close,volume})=>({date,open,high,low,close,volume}))};
  }
  const error=Error('本次回测的原始行情快照已不可用；请重新回测以保存行情依据');error.status=404;throw error;
}
