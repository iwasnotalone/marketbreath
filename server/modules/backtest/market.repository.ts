import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';

type Bar = {date:string; open:number; high:number; low:number; close:number; volume:number};
type Snapshot = {source:string; dataVersion:string; collectedAt:string; rows:Bar[]};
type MarketData = Snapshot & {requestedStart:string; requestedEnd:string};
type MarketJob = {
  kind:string;
  status:string;
  input:{start:string; end:string};
  result?:{
    marketData?:MarketData;
    symbol?:string;
    dataVersion?:string;
    period?:{first:string; last:string};
  } | null;
};

export async function marketDataForJob(job:MarketJob | null | undefined):Promise<MarketData> {
  if(job?.kind!=='backtest'||job.status!=='completed'||!job.result?.period){
    throw Object.assign(Error('回测尚未完成'),{status:409});
  }
  if(job.result.marketData)return job.result.marketData;
  const {symbol,dataVersion,period}=job.result;
  if(!/^\d{6}$/.test(String(symbol))||!dataVersion){
    throw Object.assign(Error('该历史记录没有可核对的数据版本'),{status:404});
  }
  const directory=path.join(process.env.DATA_DIR||path.resolve('data'),'research-cache');
  const files=(await readdir(directory)).filter(f=>f.startsWith(symbol+'-')&&f.endsWith('.json')).sort().reverse();
  for(const file of files){
    let data:Snapshot;
    try{data=JSON.parse(await readFile(path.join(directory,file),'utf8'));}catch{continue;}
    if(data.dataVersion!==dataVersion)continue;
    return {
      source:data.source,dataVersion,collectedAt:data.collectedAt,
      requestedStart:job.input.start,requestedEnd:job.input.end,
      rows:data.rows.filter(r=>r.date>=period.first&&r.date<=period.last)
        .map(({date,open,high,low,close,volume})=>({date,open,high,low,close,volume}))
    };
  }
  throw Object.assign(Error('本次回测的原始行情快照已不可用；请重新回测以保存行情依据'),{status:404});
}
