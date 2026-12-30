import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
import pg from 'pg';
import {migrate} from '../../../platform/db.mjs';
import {Billing,normalizeUsage,usageCost} from '../../../platform/billing.mjs';
import {modelConfig} from '../../research/chat-models.ts';

test('legacy billing exports share the typed ledger singleton and policy',async()=>{
  const legacy=await import('../../../platform/billing.mjs');
  const ledger=await import('../ledger.service.ts');
  const policy=await import('../policy.ts');
  const api=['Billing','billing','billingEnabled','meteredAnswer','normalizeUsage','settingsSchema','usageCost'];
  assert.deepEqual(Object.keys(legacy),api);
  for(const name of api)assert.equal(legacy[name],ledger[name]??policy[name]);
});

test('normalizes cached tokens from supported adapters and refuses missing usage',()=>{
  for(const usage of [{prompt_tokens:100,completion_tokens:20,prompt_cache_hit_tokens:40},{input_tokens:100,output_tokens:20,input_tokens_details:{cached_tokens:40}},{input_tokens:100,output_tokens:20,input_token_details:{cache_read:40}}]){
    assert.deepEqual(normalizeUsage(usage),{input:100,output:20,cached:40});
    assert.equal(usageCost(normalizeUsage(usage),{input:2,output:8,cached:0.5}),300);
  }
  for(const u of [null,{}, {total_tokens:100},{input_tokens:-1,output_tokens:2},{input_tokens:1,output_tokens:2,input_tokens_details:{cached_tokens:3}}])assert.equal(normalizeUsage(u),null);
});
test('credits reserve atomically, enforce budgets, settle usage and preserve uncertainty',{timeout:60000},async t=>{
  const lite=new PGlite();await lite.waitReady;const db=new pg.Pool({...createPgConfig(lite),max:1});const b=new Billing(db);
  const owner=randomUUID(),other=randomUUID();
  try{
    await migrate(db);
    for(const [id,phone] of [[owner,'13811110001'],[other,'13811110002']])await db.query('INSERT INTO app_users(id,phone,nickname) VALUES($1,$2,$3)',[id,phone,'fixture']);
    await db.query("UPDATE ai_settings SET config=config || '{\"mode\":\"cost\"}'::jsonb");const base=await b.settings();const config={...base,dailyCredits:100,rates:{deepseek:{model:modelConfig('deepseek').model,input:2,output:8,cached:0.5}}};
    const reset=async()=>{await db.query('DELETE FROM ai_charges');await db.query('DELETE FROM ai_budgets');await db.query('DELETE FROM ai_accounts');await db.query('UPDATE ai_settings SET config=$1',[config]);};
    await t.test('only script generation gets the longer output budget, respecting reductions',async()=>{
      await reset();
      await db.query("UPDATE ai_settings SET config=config || '{\"mode\":\"requests\"}'::jsonb");
      const id=await b.begin(owner,'lab_script','deepseek');
      const call=await b.before(id,'answer','generate');
      assert.equal(call.maxOutputTokens,8000);
      await b.after(call.callId,{input_tokens:100,output_tokens:3119});
      await db.query("UPDATE ai_settings SET config=config || '{\"maxLabScriptTokens\":4000}'::jsonb");
      assert.equal((await b.before(id,'answer','generate')).maxOutputTokens,4000);
      const normal=await b.begin(other,'lab','deepseek');
      assert.equal((await b.before(normal,'answer','plan')).maxOutputTokens,2000);
      await reset();
      await db.query("UPDATE ai_settings SET config=config || '{\"rates\":{}}'::jsonb");
    });
    await t.test('missing price blocks before any allocation',async()=>{
      await assert.rejects(b.begin(owner,'analysis','deepseek'),/单价/);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM ai_budgets')).rows[0].n,0);
    });
    await t.test('two simultaneous requests cannot both reserve; cached use rounds once per task',async()=>{
      await reset();const both=await Promise.allSettled([b.begin(owner,'analysis','deepseek'),b.begin(owner,'summary','deepseek')]);
      assert.equal(both.filter(x=>x.status==='fulfilled').length,1);const id=both.find(x=>x.status==='fulfilled').value;
      assert.equal((await b.summary(owner)).remaining,80);
      for(let i=0;i<2;i++){const call=await b.before(id,'agent',['hello']);assert.equal(call.maxOutputTokens,2000);await b.after(call.callId,{input_tokens:100,output_tokens:20,input_token_details:{cache_read:40}});}
      await b.settle(id);await b.settle(id);
      const row=(await db.query('SELECT * FROM ai_budgets WHERE id=$1',[id])).rows[0];assert.equal(Number(row.cost_micros),600);assert.equal(row.credits,1);assert.equal((await b.summary(owner)).remaining,99);
    });
    await t.test('global cap includes reserved budgets, across different users',async()=>{
      await reset();await db.query('UPDATE ai_settings SET config=$1',[{...config,globalDailyCny:0.2}]);
      const id=await b.begin(owner,'analysis','deepseek');await assert.rejects(b.begin(other,'analysis','deepseek'),/总预算/);await b.settle(id);
      assert.ok(await b.begin(other,'analysis','deepseek'));
    });
    await t.test('daily plus bonus allocation refunds only unspent bonus',async()=>{
      await reset();await db.query('INSERT INTO ai_accounts(owner_id,daily_credits,bonus_credits) VALUES($1,1,30)',[owner]);
      const id=await b.begin(owner,'analysis','deepseek');assert.equal((await b.summary(owner)).bonus,11);
      const call=await b.before(id,'answer','test');await b.after(call.callId,{input_tokens:1000,output_tokens:2000});await b.settle(id);
      const s=await b.summary(owner);assert.equal(s.daily,0);assert.equal(s.bonus,29);assert.equal(s.records[0].credits,2);
    });
    await t.test('unreported usage stays frozen until explicit reconciliation',async()=>{
      await reset();const id=await b.begin(owner,'summary','deepseek');const call=await b.before(id,'answer','test');await b.after(call.callId,null);
      await assert.rejects(b.before(id,'answer','test'),/未确认/);await b.settle(id);
      const s=await b.summary(owner);assert.equal(s.remaining,80);assert.equal(s.records[0].status,'review');
      assert.equal((await db.query('SELECT cost_micros FROM ai_charges WHERE id=$1',[call.callId])).rows[0].cost_micros,null);
    });
    await t.test('definitive rejection releases all credits',async()=>{
      await reset();const id=await b.begin(owner,'summary','deepseek');const call=await b.before(id,'answer','test');await b.after(call.callId,null,{definitive:true});await b.settle(id);assert.equal((await b.summary(owner)).remaining,100);
    });
    await t.test('every call checks suspension, output bound, context and rounds',async()=>{
      await reset();await db.query('UPDATE ai_settings SET config=$1',[{...config,maxCalls:1,maxOutputTokens:128,maxInputBytes:1000}]);
      const id=await b.begin(owner,'analysis','deepseek');await assert.rejects(b.before(id,'answer','x'.repeat(1001)),/上下文/);
      await db.query('UPDATE ai_accounts SET disabled=true WHERE owner_id=$1',[owner]);await assert.rejects(b.before(id,'answer','test'),/暂停/);await db.query('UPDATE ai_accounts SET disabled=false WHERE owner_id=$1',[owner]);
      const call=await b.before(id,'answer','test');assert.equal(call.maxOutputTokens,128);await b.after(call.callId,{input_tokens:10,output_tokens:10});await assert.rejects(b.before(id,'answer','test'),/次数/);
    });
    await t.test('task budget rejects expensive call before creating charge',async()=>{
      await reset();await db.query('UPDATE ai_settings SET config=$1',[{...config,taskCredits:1}]);const id=await b.begin(owner,'analysis','deepseek');await assert.rejects(b.before(id,'answer','test'),/剩余积分/);assert.equal((await db.query('SELECT count(*)::int AS n FROM ai_charges')).rows[0].n,0);
    });
    await t.test('crashed direct calls become review, safe no-call reservations are released',async()=>{
      await reset();const id=await b.begin(owner,'summary','deepseek');await b.before(id,'answer','test');await db.query("UPDATE ai_budgets SET created_at=now()-interval '12 minutes' WHERE id=$1",[id]);await b.recover();assert.equal((await b.summary(owner)).records[0].status,'review');
      const safe=await b.begin(other,'summary','deepseek');await db.query("UPDATE ai_budgets SET created_at=now()-interval '12 minutes' WHERE id=$1",[safe]);await b.recover();assert.equal((await b.summary(other)).remaining,100);
    });
    await t.test('Shanghai new day renews free credits but never releases unknown global budget',async()=>{
      await reset();await db.query('UPDATE ai_settings SET config=$1',[{...config,globalDailyCny:0.2}]);const id=await b.begin(owner,'summary','deepseek');const call=await b.before(id,'answer','test');await b.after(call.callId,null);await b.settle(id);await db.query("UPDATE ai_budgets SET day=day-1 WHERE id=$1",[id]);
      assert.equal((await b.summary(owner)).daily,100);await assert.rejects(b.begin(other,'summary','deepseek'),/总预算/);
    });
  }finally{await db.end();await lite.close();}
});
