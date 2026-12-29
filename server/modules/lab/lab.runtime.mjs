import path from 'node:path';
import {enabled as platform} from '../../platform/config.mjs';

export const LAB_LIMITS=Object.freeze({timeout:300,maxConcurrent:2,maxSteps:24,maxCodeBytes:256*1024,maxTableRows:1000,maxTables:8,maxCharts:4,maxChartPoints:600,maxMessages:10,maxScripts:4,maxRuns:6,maxSessions:4});

// 快照、沙箱与 SQLite 必须在调用时解析到同一个数据目录。
export function dataDir(){return process.env.DATA_DIR||path.resolve('data');}

export async function loadAuth(){
  const auth=platform?await import('../auth/postgres-session.repository.ts'):await import('../auth/sqlite-session.repository.ts');
  const rateLimit=platform?(await import('../../platform/redis.mjs')).rateLimit:undefined;
  if(platform&&typeof rateLimit!=='function')throw new Error('实验室限流服务不可用');
  return {requireAuth:auth.requireAuth,protectWrite:auth.protectWrite,rateLimit};
}

export function localLimit(now=Date.now){
  const buckets=new Map();
  return (key,limit,seconds)=>{
    const time=now();
    for(const [id,entry] of buckets)if(entry.until<=time)buckets.delete(id);
    const entry=buckets.get(key)??{count:0,until:time+seconds*1000};
    buckets.set(key,entry);
    return ++entry.count<=limit;
  };
}
