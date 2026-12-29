import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';

test('native trading HTTP preserves owner isolation, write protection and immutable snapshots', async t => {
  process.env.AGENT_STACK='sqlite';
  const dir=process.env.DATA_DIR=mkdtempSync(join(tmpdir(),'trading-'));
  const {authDb}=await import('../../auth/sqlite-session.repository.ts');
  t.after(()=>{authDb.close();rmSync(dir,{recursive:true,force:true});});
  const compatibility=await import('../trading.repository.ts');
  assert.equal(typeof compatibility.getStrategy,'function');
  const {TradingStrategyModule}=await import('../trading.controller.ts');
  const {resolveTradingSnapshot:resolve}=await import('../../backtest/trading-snapshot.ts');
  const app=await NestFactory.create(TradingStrategyModule,{logger:false,abortOnError:false});
  await app.listen(0,'127.0.0.1');
  t.after(()=>app.close());
  const base=await app.getUrl()+'/api/strategies';
  const owner=createHash('sha256').update(randomUUID()).digest('hex'), other=createHash('sha256').update(randomUUID()).digest('hex');
  for(const id of [owner,other]){
    authDb.prepare('INSERT INTO users(id,username,password,nickname,created_at) VALUES(?,?,?,?,?)').run(id,id,'',id,'now');
    authDb.prepare('INSERT INTO sessions VALUES(?,?,?)').run(createHash('sha256').update(id).digest('hex'),id,Date.now()+60000);
  }
  async function request(path,status,body,user=owner){
    const res=await fetch(base+path,{method:body?'POST':'GET',headers:{Cookie:'stock_session='+user,'X-App-Request':'stock-web','Content-Type':'application/json'},body:JSON.stringify(body)});
    const data=await res.json();assert.equal(res.status,status,JSON.stringify(data));return data;
  }
  await request('',401,undefined,'');
  assert.equal((await fetch(base,{method:'POST',headers:{Cookie:'stock_session='+owner}})).status,403);
  await request('/draft',400,{});await request('/bad',400);await request('',400,{});
  const input={title:'test',symbol:'000001',buyPrice:10,sellPrice:12,stopLoss:9};
  const saved=await request('',201,input), path='/'+saved.id;
  assert.deepEqual(await request('',200),{strategies:[saved]});
  assert.deepEqual(await request(path,200),saved);
  assert.deepEqual(await request('',200,undefined,other),{strategies:[]});
  await request(path,404,undefined,other);await request(path,404,input,other);await request(path+'/delete',404,{},other);
  const body={strategyId:saved.id,symbol:'invalid',strategyTitle:'invalid'};
  assert.equal(await resolve(input,owner),input);
  await assert.rejects(resolve({strategyId:'bad'},owner),{status:400,message:'策略编号无效'});
  await assert.rejects(resolve(body,other),{status:404,message:'策略不存在'});
  const snapshot=await resolve(body,owner);
  assert.deepEqual(snapshot,{strategyId:saved.id,strategyTitle:'test',strategyType:'winrate',symbol:'000001',entryMode:'fixed',buyPrice:10,sellPrice:12,stopLoss:9,jBuy:0,jSell:100,maPeriod:undefined});
  assert.deepEqual(await resolve({...body,entryMode:'ma',maPeriod:20},owner),{...snapshot,entryMode:'ma',maPeriod:20,buyPrice:null});
  assert.deepEqual(await resolve({...body,entryMode:'kdj',jBuy:-2},owner),{...snapshot,entryMode:'kdj',jBuy:-2,buyPrice:null,sellPrice:null});
  const updated=await request(path,200,{...input,title:'changed',sourceJobId:randomUUID()});
  assert.deepEqual(updated,{...saved,title:'changed'});
  assert.equal(snapshot.strategyTitle,'test');
  assert.deepEqual(await request(path+'/delete',200,{}),{ok:true});
  assert.equal(await compatibility.getStrategy(saved.id,owner),null);
});
