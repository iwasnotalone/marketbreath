import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {createPgConfig} from '@electric-sql/pglite/node-postgres';
import {migrate} from '../../../platform/db.mjs';
import {retrieve,__setEmbeddingExtractor} from '../../../platform/pipeline.mjs';
import {rerankMethod} from '../../../platform/config.mjs';

// Local embedding reranker under test. The heavy @xenova/transformers model is never
// loaded: the extractor singleton is injected through __setEmbeddingExtractor, so this
// suite runs with no network access and no model download.
const near=(actual,expected,tolerance=1e-6)=>assert.ok(Math.abs(actual-expected)<tolerance,`expected ${actual}≈${expected}`);

test('retrieve rerank method switch',{timeout:60000},async t=>{
  const lite=new PGlite();await lite.waitReady;
  const db=new pg.Pool({...createPgConfig(lite),max:1});
  await migrate(db);
  t.after(async()=>{__setEmbeddingExtractor(null);await db.end();await lite.close();});

  const owner=randomUUID(),base=randomUUID(),versionId=randomUUID();
  await db.query('INSERT INTO app_users(id,phone,nickname,role) VALUES($1,$2,$3,$4)',[owner,'owner','tester','user']);
  await db.query('INSERT INTO knowledge_bases(id,owner_id,title) VALUES($1,$2,$3)',[base,owner,'测试知识库']);
  await db.query("INSERT INTO knowledge_versions(id,base_id,number,content,constraints,status,chunk_version) VALUES($1,$2,1,'','{}','ready','paragraph-800-v1')",[versionId,base]);
  const version={id:versionId,base_id:base};
  const seedChunks=[
    {content:'苹果 第一',search:'苹果 第一'},
    {content:'苹果 第二',search:'苹果 第二'},
    {content:'苹果 第三',search:'苹果 第三'},
    {content:'苹果 '+'很'.repeat(7000),search:'苹果 很'},
  ];
  for(let ordinal=0;ordinal<seedChunks.length;ordinal++){
    const {content,search}=seedChunks[ordinal];
    await db.query("INSERT INTO knowledge_chunks(id,version_id,ordinal,content,search) VALUES($1,$2,$3,$4,to_tsvector('simple',$5))",[randomUUID(),versionId,ordinal,content,search]);
  }
  const task={id:randomUUID(),owner_id:owner,attempt_id:randomUUID(),input:{baseId:base,question:'苹果'}};
  await db.query("INSERT INTO agent_tasks(id,owner_id,kind,status,input,trace_id,idempotency_key,attempt_id) VALUES($1,$2,'analysis','completed',$3,$4,$5,$6)",[task.id,owner,JSON.stringify(task.input),'trace','key',task.attempt_id]);
  await db.query("INSERT INTO task_attempts(id,task_id,number,status) VALUES($1,$2,1,'completed')",[task.attempt_id,task.id]);
  const signal={throwIfAborted(){},aborted:false};
  const models={};

  await t.test('keyword (default) keeps postgres order',async()=>{
    __setEmbeddingExtractor(null);
    // No `method` option supplied: the default from config is 'keyword'.
    assert.equal(rerankMethod,'keyword');
    const detail=await retrieve(task,version,models,signal,db);
    assert.equal(detail.rankingMethod,'postgres');
    assert.deepEqual(detail.selected.map(x=>x.ordinal),[0,1,2]);
    assert.ok(detail.selected.every(x=>x.rerankScore===null));
    assert.equal(detail.degraded,null);
  });

  await t.test('embedding branch reorders via injected rerank and applies budget',async()=>{
    // Extract a feature tensor that ranks candidate 2 highest, then 1, then 0; the
    // oversized candidate 3 scores 0 so it would be last even before the budget drop.
    __setEmbeddingExtractor(async texts=>({
      dims:[texts.length,3],
      data:[
        1,0,0,               // row 0: query
        0,0,1,               // candidate 0 -> cosine 0
        0.5,Math.sqrt(3)/2,0,// candidate 1 -> cosine 0.5
        1,0,0,               // candidate 2 -> cosine 1
        0,1,0,               // candidate 3 (oversized) -> cosine 0
      ],
    }));
    const detail=await retrieve(task,version,models,signal,db,{method:'embedding'});
    assert.equal(detail.rankingMethod,'embedding');
    assert.equal(detail.degraded,null);
    assert.deepEqual(detail.selected.map(x=>x.ordinal),[2,1,0]);
    near(detail.selected[0].rerankScore,1);
    near(detail.selected[1].rerankScore,0.5);
    near(detail.selected[2].rerankScore,0);
    // The 7000+ char candidate must be dropped by the 6000-char budget loop.
    assert.ok(!detail.selected.some(x=>x.ordinal===3));
  });

  await t.test('embedding failure falls back to keyword without throwing',async()=>{
    __setEmbeddingExtractor(async()=>{throw new Error('model load failed');});
    const detail=await retrieve(task,version,models,signal,db,{method:'embedding'});
    assert.equal(detail.rankingMethod,'postgres');
    assert.deepEqual(detail.selected.map(x=>x.ordinal),[0,1,2]);
    assert.equal(detail.degraded,'嵌入重排序不可用，采用关键词相关性排序');
    assert.ok(detail.selected.every(x=>x.rerankScore===null));
  });
});
