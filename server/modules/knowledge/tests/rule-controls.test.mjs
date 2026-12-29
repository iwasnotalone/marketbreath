import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
import {migrate} from '../../../platform/db.mjs';
import {Store} from '../../../platform/store.mjs';
import {execute} from '../../../platform/pipeline.mjs';
test('disabled and deleted rules cannot apply to new tasks; old evidence and ownership survive',async()=>{
  const lite=new PGlite();await lite.waitReady;const db=new pg.Pool({...createPgConfig(lite),max:1});
  try{
    await migrate(db);await migrate(db);const store=new Store(db),owner=randomUUID(),other=randomUUID();
    await db.query("INSERT INTO app_users(id,phone,nickname) VALUES($1,'13900000001','owner'),($2,'13900000002','other')",[owner,other]);
    const rule=await store.saveKnowledge(owner,{title:'Lifecycle',content:'Entry needs exit'});
    await db.query("UPDATE knowledge_versions SET status='ready' WHERE id=$1",[rule.versionId]);
    await db.query('UPDATE knowledge_bases SET active_version=$2 WHERE id=$1',[rule.baseId,rule.versionId]);
    const input=()=>({question:'Discuss',conversationId:randomUUID(),baseId:rule.baseId});
    const old=await store.submit(owner,'analysis',input());assert.equal(old.input.versionId,rule.versionId);
    await assert.rejects(store.changeKnowledge(other,rule.baseId,{remove:true}),/不存在/);
    await store.changeKnowledge(owner,rule.baseId,{enabled:false});
    const disabled=await store.submit(owner,'analysis',input());assert.equal(disabled.input.versionId,null);assert.equal(disabled.input.baseId,null);
    await store.saveKnowledge(owner,{baseId:rule.baseId,title:'Lifecycle v2',content:'Updated while disabled'});
    assert.equal((await db.query('SELECT enabled FROM knowledge_bases WHERE id=$1',[rule.baseId])).rows[0].enabled,false);
    await store.changeKnowledge(owner,rule.baseId,{enabled:true});
    assert.equal((await store.submit(owner,'analysis',input())).input.versionId,rule.versionId);
    const second=await store.saveKnowledge(owner,{title:'Second enabled',content:'Limit position',constraints:{maxPositionPct:10}});
    await db.query("UPDATE knowledge_versions SET status='ready' WHERE id=$1",[second.versionId]);
    await db.query('UPDATE knowledge_bases SET active_version=$2 WHERE id=$1',[second.baseId,second.versionId]);
    const automatic=()=>store.submit(owner,'analysis',{question:'Discuss automatically',conversationId:randomUUID(),autoRules:true});
    const both=await automatic();assert.deepEqual(new Set(both.input.ruleVersions.map(v=>v.versionId)),new Set([rule.versionId,second.versionId]));
    await execute(await store.claim(both.id),new AbortController().signal,{db,taskStore:store,send:async()=>{},
      compute:async()=>({plan:{shares:100,entryCap:10},metrics:{close:10}}),
      models:{answer:async(_task,messages)=>{const input=JSON.parse(messages.at(-1).content);assert.equal(input.constraints.maxPositionPct,10);assert.equal(input.constraintChecks.length,1);return 'Rules checked';}}
    });
    assert.equal((await store.get(both.id,owner)).result.ruleVersions.length,2);
    await store.changeKnowledge(owner,second.baseId,{enabled:false});
    assert.deepEqual((await automatic()).input.ruleVersions.map(v=>v.versionId),[rule.versionId]);
    assert.equal((await store.submit(other,'analysis',{question:'Private',conversationId:randomUUID(),autoRules:true})).input.ruleVersions.length,0);
    await store.changeKnowledge(owner,rule.baseId,{remove:true});
    assert.equal((await automatic()).input.ruleVersions.length,0);
    assert.equal((await store.submit(owner,'analysis',input())).input.versionId,null);
    assert.equal((await store.get(old.id,owner)).input.versionId,rule.versionId);
    assert.equal((await db.query('SELECT content FROM knowledge_versions WHERE id=$1',[rule.versionId])).rows[0].content,'Entry needs exit');
    await assert.rejects(store.changeKnowledge(owner,rule.baseId,{enabled:true}),/不存在/);
    await assert.rejects(store.saveKnowledge(owner,{baseId:rule.baseId,title:'Restore',content:'No'}),/不存在/);
  }finally{await db.end();await lite.close();}
});
