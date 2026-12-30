import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {SqliteBilling} from '../sqlite-ledger.ts';

const usersDdl=`CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,nickname TEXT NOT NULL,password TEXT NOT NULL,created_at TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user',phone TEXT)`;

function freshDb(){
  const dir=mkdtempSync(join(tmpdir(),'sqlite-quota-'));
  const file=join(dir,'billing.sqlite');
  const db=new DatabaseSync(file);
  db.exec(usersDdl);
  return {dir,file,db};
}
function seed(db,role='user'){
  const id=randomUUID();
  db.prepare('INSERT INTO users(id,username,nickname,password,created_at,role) VALUES(?,?,?,?,?,?)')
    .run(id,id,'fixture','x',new Date().toISOString(),role);
  return id;
}
const age=billing=>billing.db.prepare('UPDATE ai_budgets SET created_at=created_at-4000').run();
async function spend(billing,owner,n){for(let i=0;i<n;i++){const id=await billing.begin(owner,'analysis','deepseek');const c=await billing.before(id,'answer','fixture');await billing.after(c.callId,null);await billing.settle(id);age(billing);}}

test('SQLite quota ledger enforces the deployed daily rule and admin role exemption',{timeout:60000},async t=>{
  await t.test('simultaneous reservations for one owner consume only one bonus credit',async t=>{
    const {dir,db}=freshDb(),b=new SqliteBilling(db),owner=seed(db);
    t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
    await b.account(owner);
    db.prepare('UPDATE ai_accounts SET daily_credits=0,bonus_credits=1 WHERE owner_id=?').run(owner);
    const results=await Promise.allSettled([b.begin(owner,'analysis'),b.begin(owner,'analysis')]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
    assert.equal((await b.summary(owner)).bonus,0);
  });
  await t.test('restart preserves fresh holds and settles abandoned attempts exactly once',async t=>{
    const {dir,file,db}=freshDb(),b=new SqliteBilling(db),owner=seed(db),other=seed(db);
    let connection=db;
    t.after(()=>{if(connection.isOpen)connection.close();rmSync(dir,{recursive:true,force:true});});
    const unused=await b.begin(owner,'analysis'),started=await b.begin(other,'analysis');
    await b.before(started,'answer','fixture');
    db.exec('UPDATE ai_budgets SET created_at=created_at-600000');
    db.close();
    connection=new DatabaseSync(file);
    const next=new SqliteBilling(connection);
    await assert.rejects(next.begin(owner,'analysis'),e=>e.status===409);
    connection.exec('UPDATE ai_budgets SET created_at=created_at-120000');
    await next.begin(owner,'analysis');
    assert.equal(next.budget(unused).status,'settled');
    assert.equal(next.budget(unused).credits,0);
    assert.equal((await next.summary(other)).remaining,9);
    assert.equal(next.budget(started).status,'settled');
    assert.equal(next.budget(started).credits,1);
    await next.settle(started);
    assert.equal((await next.summary(other)).remaining,9);
  });
  await t.test('normal user: 10 allowed, the 11th is blocked',async()=>{
    const {dir,db}=freshDb();const b=new SqliteBilling(db);
    const owner=seed(db,'user');
    await spend(b,owner,10);
    const s=await b.summary(owner);
    assert.equal(s.remaining,0);assert.equal(s.daily,0);assert.equal(s.dailyLimit,10);assert.equal(s.unlimited,false);
    await assert.rejects(b.begin(owner,'analysis','deepseek'),e=>e.status===402&&/额度不足/.test(e.message));
    db.close();rmSync(dir,{recursive:true,force:true});
  });
  await t.test('admin (role=admin) exceeds 10 calls',async()=>{
    const {dir,db}=freshDb();const b=new SqliteBilling(db);
    const admin=seed(db,'admin');
    assert.equal((await b.summary(admin)).unlimited,true);
    await spend(b,admin,12);
    assert.equal((await b.summary(admin)).unlimited,true);
    db.close();rmSync(dir,{recursive:true,force:true});
  });
  await t.test('restart does not reset the daily count',async()=>{
    const {dir,file,db}=freshDb();let b=new SqliteBilling(db);
    const owner=seed(db,'user');
    await spend(b,owner,10);
    db.close();
    const reopened=new DatabaseSync(file);b=new SqliteBilling(reopened);
    assert.equal((await b.summary(owner)).remaining,0);
    await assert.rejects(b.begin(owner,'analysis','deepseek'),/额度不足/);
    reopened.close();rmSync(dir,{recursive:true,force:true});
  });
  await t.test('global daily cap still applies',async()=>{
    const {dir,db}=freshDb();const b=new SqliteBilling(db);
    const owner=seed(db,'user'),other=seed(db,'user');
    const config=await b.settings();
    await db.prepare('UPDATE ai_settings SET config=? WHERE id=1').run(JSON.stringify({...config,globalDailyTasks:1}));
    const id=await b.begin(owner,'analysis','deepseek');
    await assert.rejects(b.begin(other,'analysis','deepseek'),/全站/);
    await b.settle(id);
    db.close();rmSync(dir,{recursive:true,force:true});
  });
  await t.test('disabled account is blocked',async()=>{
    const {dir,db}=freshDb();const b=new SqliteBilling(db);
    const owner=seed(db,'user');
    await b.account(owner);
    await db.prepare('UPDATE ai_accounts SET disabled=1 WHERE owner_id=?').run(owner);
    await assert.rejects(b.begin(owner,'analysis','deepseek'),/暂停/);
    db.close();rmSync(dir,{recursive:true,force:true});
  });
  await t.test('definitive rejection refunds the daily credit',async()=>{
    const {dir,db}=freshDb();const b=new SqliteBilling(db);
    const owner=seed(db,'user');
    const before=await b.summary(owner);
    const id=await b.begin(owner,'summary','deepseek');
    const c=await b.before(id,'answer','fixture');
    await b.after(c.callId,null,{definitive:true});
    await b.settle(id);
    assert.equal((await b.summary(owner)).remaining,before.remaining);
    db.close();rmSync(dir,{recursive:true,force:true});
  });
});
