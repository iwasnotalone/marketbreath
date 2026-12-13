import 'dotenv/config';
import {DatabaseSync} from 'node:sqlite';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {pool,transaction} from '../server/platform/db.mjs';
import {traceId} from '../server/platform/telemetry.mjs';
import {importRules} from '../server/platform/import-rules.mjs';
const directory=process.env.LEGACY_DATA_DIR||process.env.DATA_DIR||path.resolve('data');
const authFile=path.join(directory,'auth.sqlite'),researchFile=path.join(directory,'research.sqlite');
if(!existsSync(authFile))throw Error('No auth.sqlite at LEGACY_DATA_DIR');
const auth=new DatabaseSync(authFile,{readOnly:true});const research=existsSync(researchFile)?new DatabaseSync(researchFile,{readOnly:true}):null;
try {
  const users=auth.prepare('SELECT * FROM users').all().filter(u=>u.phone);
  const ids=new Set(users.map(u=>u.id));
  const conversations=research?.prepare('SELECT * FROM conversations').all().filter(c=>ids.has(c.owner_id))||[];
  const tasks=research?.prepare('SELECT * FROM jobs').all().filter(t=>ids.has(t.owner_id))||[];
  const hasRules=auth.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rule_bases'").get();
  const bases=hasRules?auth.prepare('SELECT * FROM rule_bases').all().filter(b=>ids.has(b.owner_id)):[];
  const baseIds=new Set(bases.map(b=>b.id));
  const versions=hasRules?auth.prepare('SELECT * FROM rule_versions').all().filter(v=>baseIds.has(v.base_id)):[];
  console.log(JSON.stringify({ruleBases:bases.length,ruleVersions:versions.length}));
  console.log(JSON.stringify({users:users.length,conversations:conversations.length,tasks:tasks.length,mode:process.argv.includes('--apply')?'apply':'preview',note:'No source files changed. Sessions are not migrated; sign in again. Legacy ownerless records stay in SQLite.'}));
  if(process.argv.includes('--apply'))await transaction(async client=>{
    await client.query('SELECT pg_advisory_xact_lock(72260402)');
    for(const u of users)await client.query('INSERT INTO app_users(id,phone,nickname,role,created_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING',[u.id,u.phone,u.nickname,u.role||'user',u.created_at]);
    await importRules(client,bases,versions);
    for(const c of conversations)await client.query('INSERT INTO app_conversations(id,owner_id,title,context,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING',[c.id,c.owner_id,c.title,JSON.parse(c.context),c.created_at,c.updated_at]);
    for(const t of tasks){const interrupted=['queued','running'].includes(t.status);await client.query('INSERT INTO agent_tasks(id,owner_id,kind,status,input,result,error,trace_id,idempotency_key,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(id) DO NOTHING',[t.id,t.owner_id,t.kind,interrupted?'failed':t.status,JSON.parse(t.input),t.result?JSON.parse(t.result):null,interrupted?'旧服务未完成任务，迁移后需重新提交':t.error,traceId(),'legacy:'+t.id,t.created_at,t.updated_at]);}
  });
}finally{auth.close();research?.close();await pool.end();}
