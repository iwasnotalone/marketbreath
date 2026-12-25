import 'dotenv/config';
import {DatabaseSync} from 'node:sqlite';
import {existsSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pool,transaction} from '../server/platform/db.mjs';
import {traceId} from '../server/platform/telemetry.mjs';
import {importRules} from '../server/platform/import-rules.mjs';

class ImportError extends Error {}

function snapshot(directory){
  if(!directory||realpathSync(directory)===realpathSyncIfPresent(process.env.DATA_DIR||'data'))
    throw new ImportError('Set LEGACY_DATA_DIR to an isolated SQLite backup');
  const authFile=path.join(directory,'auth.sqlite'),researchFile=path.join(directory,'research.sqlite');
  for(const file of [authFile,researchFile]){
    if(['-wal','-journal','-shm'].some(suffix=>existsSync(file+suffix)))
      throw new ImportError('Use standalone, checkpointed SQLite copies');
  }
  const auth=new DatabaseSync(authFile,{readOnly:true});
  let research;
  try{
    if(existsSync(researchFile))research=new DatabaseSync(researchFile,{readOnly:true});
    const rows=(table,db=auth)=>db.prepare(`SELECT * FROM ${table}`).all();
    const optional=table=>auth.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)?rows(table):[];
    const users=rows('users');
    const ids=new Set(users.map(u=>u.id));
    if(ids.size!==users.length||new Set(users.map(u=>u.phone)).size!==users.length||users.some(u=>!u.phone||!u.id))
      throw new ImportError('Missing or conflicting account identifiers');
    for(const u of users){
      u.hash=/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(u.password)?u.password:null;
      delete u.password;
    }
    const bases=optional('rule_bases'),versions=optional('rule_versions');
    const strategies=optional('trading_strategies'),aiStrategyVersions=optional('ai_strategy_versions');
    const conversations=research?rows('conversations',research):[],tasks=research?rows('jobs',research):[];
    const baseIds=new Set(bases.map(b=>b.id));
    if(versions.some(v=>!baseIds.has(v.base_id))||[bases,strategies,aiStrategyVersions,conversations,tasks].some(group=>group.some(row=>!ids.has(row.owner_id))))
      throw new ImportError('Unresolved owner or rule reference');
    for(const s of [...strategies,...aiStrategyVersions])JSON.parse(s.payload);
    return {users,bases,versions,strategies,aiStrategyVersions,conversations,tasks};
  }finally{auth.close();research?.close();}
}

function realpathSyncIfPresent(file){return existsSync(file)?realpathSync(file):null;}

async function prepareTarget(client){
  await client.query('SELECT pg_advisory_xact_lock(72260402)');
  // Strategy tables are normally created by route modules, not db:migrate.
  await client.query(`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS password_hash TEXT;
    CREATE TABLE IF NOT EXISTS trading_strategies(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS ai_strategy_versions(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,parent_id TEXT,payload TEXT NOT NULL,created_at TEXT NOT NULL)`);
  const {rows}=await client.query(`SELECT quote_ident(tablename) AS name FROM pg_tables
    WHERE schemaname=current_schema() AND tablename NOT IN ('app_migrations','ai_settings') ORDER BY tablename`);
  for(const {name} of rows){
    await client.query(`LOCK TABLE ${name} IN SHARE ROW EXCLUSIVE MODE NOWAIT`);
    if((await client.query(`SELECT 1 FROM ${name} LIMIT 1`)).rowCount)throw new ImportError('Target must be empty');
  }
}

async function writeSnapshot(client,{users,bases,versions,strategies,aiStrategyVersions,conversations,tasks}){
  await prepareTarget(client);
  for(const u of users)await client.query('INSERT INTO app_users(id,phone,nickname,role,created_at,password_hash) VALUES($1,$2,$3,$4,$5,$6)',
    [u.id,u.phone,u.nickname,u.role??'user',u.created_at,u.hash]);
  for(const s of strategies)await client.query('INSERT INTO trading_strategies(id,owner_id,payload,created_at) VALUES($1,$2,$3,$4)',
    [s.id,s.owner_id,s.payload,s.created_at]);
  for(const s of aiStrategyVersions)await client.query('INSERT INTO ai_strategy_versions(id,owner_id,parent_id,payload,created_at) VALUES($1,$2,$3,$4,$5)',
    [s.id,s.owner_id,s.parent_id,s.payload,s.created_at]);
  await importRules(client,bases,versions);
  for(const b of bases)await client.query('UPDATE knowledge_bases SET enabled=$2,deleted_at=$3 WHERE id=$1',[b.id,b.enabled!==0,b.deleted_at]);
  for(const c of conversations)await client.query('INSERT INTO app_conversations(id,owner_id,title,context,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6)',
    [c.id,c.owner_id,c.title,c.context,c.created_at,c.updated_at]);
  for(const t of tasks){
    const interrupted=['queued','running','cancel_requested'].includes(t.status);
    await client.query('INSERT INTO agent_tasks(id,owner_id,kind,status,input,result,error,trace_id,idempotency_key,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [t.id,t.owner_id,t.kind,interrupted?'failed':t.status,t.input,t.result,interrupted?'旧服务未完成任务，迁移后需重新提交':t.error,traceId(),'legacy:'+t.id,t.created_at,t.updated_at]);
  }
  // importRules schedules one index job and outbox row per imported version.
  const expected={app_users:users.length,trading_strategies:strategies.length,ai_strategy_versions:aiStrategyVersions.length,
    knowledge_bases:bases.length,knowledge_versions:versions.length,app_conversations:conversations.length,
    agent_tasks:tasks.length+versions.length,task_outbox:versions.length};
  for(const [table,n] of Object.entries(expected)){
    const {rows}=await client.query(`SELECT count(*) FROM ${table}`);
    if(Number(rows[0].count)!==n)throw new ImportError(`Unexpected count: ${table}`);
  }
}

export async function importCompact({directory=process.env.LEGACY_DATA_DIR,apply=false,db=pool}={}){
  try{
    const data=snapshot(directory);
    const {users,bases,versions,strategies,aiStrategyVersions,conversations,tasks}=data;
    if(apply===true)await transaction(client=>writeSnapshot(client,data),db);
    return {mode:apply===true?'apply':'preview',users:users.length,passwordHashes:users.filter(u=>u.hash).length,
      ruleBases:bases.length,ruleVersions:versions.length,strategies:strategies.length,aiStrategyVersions:aiStrategyVersions.length,
      conversations:conversations.length,tasks:tasks.length,indexTasks:versions.length};
  }catch(error){
    if(error instanceof ImportError)throw error;
    throw new ImportError('Import failed; check SQLite backup and migrated PostgreSQL schema');
  }
}

export async function main(){
  try{
    const args=process.argv.slice(2);
    if(args.some(arg=>arg!=='--apply'))throw new ImportError('Usage: LEGACY_DATA_DIR=<copy> node scripts/import-compact.mjs [--apply]');
    if(args.length&&!process.env.DATABASE_URL)throw new ImportError('Set DATABASE_URL for apply');
    console.log(JSON.stringify(await importCompact({apply:args.includes('--apply')})));
  }catch(error){console.error(error.message);process.exitCode=1;}
  finally{await pool.end();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
