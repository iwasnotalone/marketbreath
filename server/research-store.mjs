import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
export class ResearchStore {
  constructor(file) {
    this.db=new DatabaseSync(file);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,kind TEXT NOT NULL,status TEXT NOT NULL,input TEXT NOT NULL,result TEXT,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,job_id TEXT NOT NULL,type TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL);`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY,title TEXT NOT NULL,context TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS jobs_conversation ON jobs(json_extract(input,'$.conversationId'),created_at);`);
    for(const table of ['jobs','conversations']){if(!this.db.prepare(`PRAGMA table_info(${table})`).all().some(x=>x.name==='owner_id'))this.db.exec(`ALTER TABLE ${table} ADD COLUMN owner_id TEXT`);}
    this.db.exec('CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(owner_id); CREATE INDEX IF NOT EXISTS conversations_owner ON conversations(owner_id);');
    const old=this.db.prepare("SELECT input,created_at FROM jobs WHERE kind='analysis' AND json_extract(input,'$.conversationId') IS NOT NULL ORDER BY created_at,rowid").all();
    for(const row of old){const input=JSON.parse(row.input);this.db.prepare('INSERT OR IGNORE INTO conversations(id,title,context,created_at,updated_at) VALUES(?,?,?,?,?)').run(input.conversationId,String(input.question||'股票研究').slice(0,60),JSON.stringify(input),row.created_at,row.created_at);}
  }
  create(kind,input,ownerId=null){const id=randomUUID(),now=new Date().toISOString();this.db.prepare('INSERT INTO jobs(id,kind,status,input,result,error,created_at,updated_at,owner_id) VALUES(?,?,?,?,?,?,?,?,?)').run(id,kind,'queued',JSON.stringify(input),null,null,now,now,ownerId);return id;}
  get(id){const r=this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id);return r?{id:r.id,ownerId:r.owner_id,kind:r.kind,status:r.status,input:JSON.parse(r.input),result:r.result?JSON.parse(r.result):null,error:r.error,createdAt:r.created_at,updatedAt:r.updated_at}:null;}
  list(kind,ownerId=null){return this.db.prepare('SELECT id FROM jobs WHERE kind=? AND owner_id IS ? ORDER BY created_at DESC LIMIT 30').all(kind,ownerId).map(r=>this.get(r.id));}
  conversation(id){const row=this.db.prepare('SELECT * FROM conversations WHERE id=?').get(id);return row?{id:row.id,ownerId:row.owner_id,title:row.title,context:JSON.parse(row.context),createdAt:row.created_at,updatedAt:row.updated_at}:null;}
  conversations(ownerId=null){return this.db.prepare('SELECT id FROM conversations WHERE owner_id IS ? ORDER BY updated_at DESC,rowid DESC LIMIT 100').all(ownerId).map(r=>this.conversation(r.id));}
  conversationJobs(id){return this.db.prepare("SELECT id FROM jobs WHERE kind='analysis' AND json_extract(input,'$.conversationId')=? ORDER BY created_at,rowid").all(id).map(r=>this.get(r.id));}
  saveConversation(id,input,ownerId=null){const now=new Date().toISOString();this.db.prepare('INSERT INTO conversations(id,title,context,created_at,updated_at,owner_id) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET context=excluded.context,updated_at=excluded.updated_at').run(id,String(input.question||'股票研究').slice(0,60),JSON.stringify(input),now,now,ownerId);}
  update(id,status,result=null,error=null){this.db.prepare('UPDATE jobs SET status=?,result=?,error=?,updated_at=? WHERE id=?').run(status,result?JSON.stringify(result):null,error,new Date().toISOString(),id);}
  event(id,type,payload){this.db.prepare('INSERT INTO events(job_id,type,payload,created_at) VALUES(?,?,?,?)').run(id,type,JSON.stringify(payload),new Date().toISOString());}
  events(id,after=0){return this.db.prepare('SELECT * FROM events WHERE job_id=? AND seq>? ORDER BY seq').all(id,after).map(r=>({seq:r.seq,type:r.type,payload:JSON.parse(r.payload),time:r.created_at}));}
  recover(){const rows=this.db.prepare("SELECT id FROM jobs WHERE status IN ('queued','running')").all();for(const {id} of rows){this.update(id,'failed',null,'服务重启中断了任务，请手动重新提交');this.event(id,'failed',{message:'服务重启中断了任务，请手动重新提交'});}}
  close(){this.db.close();}
}
