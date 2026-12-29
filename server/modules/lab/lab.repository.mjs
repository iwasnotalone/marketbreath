import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {enabled as platform} from '../../platform/config.mjs';
import {dataDir} from './lab.runtime.mjs';

const DDL=[
  'CREATE TABLE IF NOT EXISTS lab_conversations(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,step INTEGER NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS lab_conversations_owner ON lab_conversations(owner_id,created_at)',
  'CREATE TABLE IF NOT EXISTS lab_steps(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,conversation_id TEXT NOT NULL,step INTEGER NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS lab_steps_conversation ON lab_steps(conversation_id,step)',
];

async function createStore(){
  if(platform){
    const {pool}=await import('../../platform/db.mjs');
    for(const sql of DDL)await pool.query(sql);
    return {
      async create(owner,payload){
        const id=randomUUID();
        await pool.query('INSERT INTO lab_conversations(id,owner_id,step,payload,created_at) VALUES($1,$2,0,$3,$4)',[id,owner,JSON.stringify(payload),new Date().toISOString()]);
        return id;
      },
      async update(id,owner,expectedStep,payload){
        const result=await pool.query('UPDATE lab_conversations SET step=$3,payload=$4 WHERE id=$1 AND owner_id=$2 AND step=$5',[id,owner,payload.step,JSON.stringify(payload),expectedStep]);
        if(!result.rowCount)return false;
        for(const step of payload.newSteps??[])await this.append(owner,id,payload.step,step);
        return true;
      },
      async get(id,owner){
        const {rows:[row]}=await pool.query('SELECT * FROM lab_conversations WHERE id=$1 AND owner_id=$2',[id,owner]);
        return row?{...JSON.parse(row.payload),id:row.id,ownerId:row.owner_id,step:Number(row.step),createdAt:row.created_at}:null;
      },
      async append(owner,conversationId,step,payload){
        await pool.query('INSERT INTO lab_steps(id,owner_id,conversation_id,step,payload,created_at) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),owner,conversationId,step,JSON.stringify(payload),new Date().toISOString()]);
      },
      async steps(conversationId){
        const {rows}=await pool.query('SELECT * FROM lab_steps WHERE conversation_id=$1 ORDER BY step,created_at,id',[conversationId]);
        return rows.map(row=>({...JSON.parse(row.payload),step:Number(row.step)}));
      },
    };
  }
  const {DatabaseSync}=await import('node:sqlite');
  const db=new DatabaseSync(path.join(dataDir(),'lab.sqlite'));
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL');
  for(const sql of DDL)db.exec(sql);
  return {
    async create(owner,payload){
      const id=randomUUID();
      db.prepare('INSERT INTO lab_conversations(id,owner_id,step,payload,created_at) VALUES(?,?,0,?,?)').run(id,owner,JSON.stringify(payload),new Date().toISOString());
      return id;
    },
    async update(id,owner,expectedStep,payload){
      const changed=db.prepare('UPDATE lab_conversations SET step=?,payload=? WHERE id=? AND owner_id=? AND step=?').run(payload.step,JSON.stringify(payload),id,owner,expectedStep).changes>0;
      if(!changed)return false;
      for(const step of payload.newSteps??[])await this.append(owner,id,payload.step,step);
      return true;
    },
    async get(id,owner){
      const row=db.prepare('SELECT * FROM lab_conversations WHERE id=? AND owner_id=?').get(id,owner);
      return row?{...JSON.parse(row.payload),id:row.id,ownerId:row.owner_id,step:Number(row.step),createdAt:row.created_at}:null;
    },
    async append(owner,conversationId,step,payload){
      db.prepare('INSERT INTO lab_steps(id,owner_id,conversation_id,step,payload,created_at) VALUES(?,?,?,?,?,?)').run(randomUUID(),owner,conversationId,step,JSON.stringify(payload),new Date().toISOString());
    },
    async steps(conversationId){
      return db.prepare('SELECT * FROM lab_steps WHERE conversation_id=? ORDER BY step,rowid').all(conversationId).map(row=>({...JSON.parse(row.payload),step:Number(row.step)}));
    },
  };
}

let defaultStore;
export function store(){return defaultStore??=createStore();}
