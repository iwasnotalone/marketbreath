import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
import pg from 'pg';
import {migrate} from '../../../platform/db.mjs';
import {Billing} from '../../../platform/billing.mjs';

test('request quotas work without prices and bound abuse independently of token reporting',{timeout:60000},async t=>{
  const lite=new PGlite();await lite.waitReady;
  const db=new pg.Pool({...createPgConfig(lite),max:1}),b=new Billing(db),owner=randomUUID(),other=randomUUID();
  try{
    await migrate(db);
    for(const [id,phone] of [[owner,'13833330001'],[other,'13833330002']])await db.query('INSERT INTO app_users(id,phone,nickname) VALUES($1,$2,$3)',[id,phone,'quota fixture']);
    const config=await b.settings();assert.equal(config.mode,'requests');assert.deepEqual(config.rates,{});
    const reset=async(extra={})=>{await db.query('DELETE FROM ai_charges');await db.query('DELETE FROM ai_budgets');await db.query('DELETE FROM ai_accounts');await db.query('UPDATE ai_settings SET config=$1',[{...config,...extra}]);};
    const age=()=>db.query("UPDATE ai_budgets SET created_at=now()-interval '4 seconds'");
    await t.test('multiple calls including missing usage cost exactly one count',async()=>{
      const id=await b.begin(owner,'analysis','deepseek');
      assert.equal((await b.summary(owner)).remaining,99);
      for(const usage of [null,{input_tokens:5000,output_tokens:1000}]){const c=await b.before(id,'answer','fixture');await b.after(c.callId,usage);}
      await b.settle(id);await b.settle(id);
      const s=await b.summary(owner);assert.equal(s.remaining,99);assert.equal(s.records[0].status,'settled');assert.equal(s.records[0].credits,1);
    });
    await t.test('no invocation and definitive rejection refund; uncertain execution consumes one',async()=>{
      await reset();let id=await b.begin(owner,'summary','deepseek');await b.settle(id);assert.equal((await b.summary(owner)).remaining,100);await age();
      id=await b.begin(owner,'summary','deepseek');const c=await b.before(id,'answer','fixture');await b.after(c.callId,null,{definitive:true});await b.settle(id);assert.equal((await b.summary(owner)).remaining,100);await age();
      id=await b.begin(owner,'summary','deepseek');await b.before(id,'answer','fixture');await db.query("UPDATE ai_budgets SET created_at=now()-interval '12 minutes' WHERE id=$1",[id]);await b.recover();assert.equal((await b.summary(owner)).remaining,99);assert.equal((await b.summary(owner)).records[0].status,'settled');
    });
    await t.test('daily and extra counts exhaust; next Shanghai day renews daily allowance',async()=>{
      await reset({dailyCredits:1});await db.query('INSERT INTO ai_accounts(owner_id,bonus_credits) VALUES($1,1)',[owner]);
      for(let i=0;i<2;i++){const id=await b.begin(owner,'summary','deepseek');const c=await b.before(id,'answer','fixture');await b.after(c.callId,null);await b.settle(id);await age();}
      assert.equal((await b.summary(owner)).remaining,0);await assert.rejects(b.begin(owner,'summary','deepseek'),e=>e.status===402||e.statusCode===402||/额度不足/.test(e.message));
      await db.query('UPDATE ai_budgets SET day=day-1');assert.equal((await b.summary(owner)).remaining,1);
    });
    await t.test('concurrency, rate interval and global cap block before allocation',async()=>{
      await reset({globalDailyTasks:1});const both=await Promise.allSettled([b.begin(owner,'analysis','deepseek'),b.begin(owner,'analysis','deepseek')]);assert.equal(both.filter(x=>x.status==='fulfilled').length,1);
      await assert.rejects(b.begin(other,'summary','deepseek'),/全站/);await b.settle(both.find(x=>x.status==='fulfilled').value);
      await assert.rejects(b.begin(owner,'summary','deepseek'),/频繁/);await age();await assert.rejects(b.begin(owner,'summary','deepseek'),/全站/);
    });
    await t.test('only the designated active admin can exceed personal request limits',async()=>{
      await reset({dailyCredits:0,maxCalls:1});
      assert.equal((await b.summary(owner)).unlimited,false);
      await db.query("UPDATE app_users SET role='admin' WHERE id=$1",[owner]);
      await assert.rejects(b.begin(owner,'analysis','deepseek'),/额度不足/);
      await db.query('INSERT INTO ai_accounts(owner_id,request_exempt) VALUES($1,true),($2,true) ON CONFLICT(owner_id) DO UPDATE SET request_exempt=true',[owner,other]);
      assert.equal((await b.summary(owner)).unlimited,true);
      await assert.rejects(b.begin(other,'analysis','deepseek'),/额度不足/);
      const id=await b.begin(owner,'analysis','deepseek');
      for(let i=0;i<8;i++){const c=await b.before(id,'answer','fixture');await b.after(c.callId,null);}
      await db.query("UPDATE app_users SET role='user' WHERE id=$1",[owner]);
      await assert.rejects(b.before(id,'answer','fixture'),/次数上限/);
      await b.settle(id);assert.equal((await b.summary(owner)).bonus,0);
      await db.query("UPDATE app_users SET role='admin' WHERE id=$1",[owner]);
      await db.query('UPDATE ai_accounts SET disabled=true WHERE owner_id=$1',[owner]);
      await assert.rejects(b.begin(owner,'analysis','deepseek'),/暂停/);
      await db.query("UPDATE app_users SET role='user' WHERE id=$1",[owner]);
    });
    await t.test('call bounds and suspension remain enforced without monetary pricing',async()=>{
      await reset({maxCalls:1,maxInputBytes:1000,maxOutputTokens:128});const id=await b.begin(owner,'analysis','deepseek');
      await assert.rejects(b.before(id,'answer','x'.repeat(1001)),/上下文/);
      await db.query('UPDATE ai_accounts SET disabled=true WHERE owner_id=$1',[owner]);await assert.rejects(b.before(id,'answer','fixture'),/暂停/);await db.query('UPDATE ai_accounts SET disabled=false WHERE owner_id=$1',[owner]);
      const c=await b.before(id,'answer','fixture');assert.equal(c.maxOutputTokens,128);await b.after(c.callId,null);await assert.rejects(b.before(id,'answer','fixture'),/次数上限/);
    });
  }finally{await db.end();await lite.close();}
});
