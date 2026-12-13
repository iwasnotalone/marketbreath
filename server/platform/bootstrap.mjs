import {pool} from './db.mjs';
import {cache} from './redis.mjs';
import {researchRouter,knowledgeRouter} from './routes.mjs';
import {ZodError} from 'zod';
import {traceId,log} from './telemetry.mjs';
export {researchRouter,knowledgeRouter};
export function requests(req,res,next){req.traceId=traceId();res.set('X-Trace-ID',req.traceId);const start=Date.now();res.on('finish',()=>log('http.request',{trace_id:req.traceId,method:req.method,path:req.path,status:res.statusCode,duration_ms:Date.now()-start}));next();}
export async function readiness(_req,res){const checks=await Promise.allSettled([pool.query('SELECT 1 FROM app_migrations LIMIT 1'),cache().then(c=>c.ping())]);const ready=checks.every(c=>c.status==='fulfilled');res.status(ready?200:503).json({status:ready?'ready':'unavailable',postgres:checks[0].status,redis:checks[1].status});}
export function errors(error,_req,res,_next){if(res.headersSent)return res.end();if(error instanceof ZodError)return res.status(400).json({error:error.issues.map(x=>x.message).join('；')});if(error.code==='23505')return res.status(409).json({error:'记录已存在，或当前会话仍有任务在执行'});res.status(error.status||503).json({error:error.status?error.message:'服务暂不可用，请查看服务日志'});}
