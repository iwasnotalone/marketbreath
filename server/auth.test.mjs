import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {ResearchStore} from './modules/research/sqlite-research.repository.ts';
test('explicit password registration, persistent sessions, isolation and admin protection',{timeout:60000},async()=>{
 const directory=mkdtempSync(path.join(tmpdir(),'fupan-auth-test-'));
 const research=new ResearchStore(path.join(directory,'research.sqlite'));
 const legacyConversation=randomUUID();research.saveConversation(legacyConversation,{question:'legacy'});const legacyJob=research.create('analysis',{conversationId:legacyConversation});research.update(legacyJob,'completed',{narrative:'legacy private'});research.close();
 const reservation=net.createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));const base=`http://127.0.0.1:${port}`;let processHandle,db;
 const env={...process.env,AGENT_STACK:'sqlite',DATA_DIR:directory,PORT:String(port),DEEPSEEK_API_KEY:'',OPENAI_API_KEY:'',CODEXCN_API_KEY:'',COOKIE_SECURE:'false'};
 function launch(production=false){processHandle=spawn(process.execPath,['server/index.mjs'],{cwd:process.cwd(),env:{...env,NODE_ENV:production?'production':'test'},stdio:'ignore',windowsHide:true});}
 async function ready(){
  const deadline=Date.now()+15000;
  while(Date.now()<deadline){
   if(processHandle.exitCode!==null)throw Error('Server exited before readiness: '+processHandle.exitCode);
   try{if((await fetch(base+'/api/health')).ok)return;}catch{}
   await delay(50);
  }
  throw Error('Server did not start within 15 seconds');
 }
 async function stop(){const ended=once(processHandle,'exit');processHandle.kill();await ended;}
 function client(){return {cookie:'',async call(url,body,headers={}){const r=await fetch(base+url,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json','X-App-Request':'stock-web'}),Cookie:this.cookie,...headers},body:body===undefined?undefined:JSON.stringify(body)});const c=r.headers.get('set-cookie');if(c)this.cookie=c.split(';')[0];return r;}};}
 const original=randomUUID();
 try{
  launch();await ready();db=new DatabaseSync(path.join(directory,'auth.sqlite'));db.exec('PRAGMA busy_timeout=5000');const a=client(),b=client(),guest=client();const phone='13800000001',phoneB='13800000002';
  assert.equal((await guest.call('/api/research/jobs?kind=analysis')).status,401);assert.equal((await guest.call('/api/admin/overview')).status,401);
  assert.equal((await a.call('/api/auth/login',{phone,code:'000000'})).status,400);
  assert.equal((await a.call('/api/auth/login',{phone,password:original})).status,401);
  for(const body of [{phone,password:original,nickname:'Alice'},{phone,password:randomUUID()},{phone:phoneB,password:original}]){
    const registration=await a.call('/api/auth/register',body);
    assert.equal(registration.status,200);
    assert.deepEqual(await registration.json(),{ok:true});
    assert.equal(a.cookie,'');
  }
  let response=await a.call('/api/auth/login',{phone,password:original});assert.equal(response.status,200);const alice=(await response.json()).user;assert.equal(alice.role,'user');assert.equal(alice.phone,phone);assert.equal(alice.password,undefined);assert.match(response.headers.get('set-cookie'),/HttpOnly/);assert.match(response.headers.get('set-cookie'),/SameSite=Lax/);assert.match(response.headers.get('set-cookie'),/Max-Age=2592000/);
  assert.equal((await b.call('/api/auth/login',{phone:phoneB,password:original})).status,200);
  assert.equal((await guest.call('/api/knowledge')).status,401);
  const caps=await (await a.call('/api/research/capabilities')).json();assert.equal(caps.knowledge,true);assert.equal(caps.knowledgeIndexing,false);
  assert.equal((await a.call('/api/knowledge',{title:'',content:''})).status,400);
  assert.equal((await a.call('/api/knowledge',{title:'规则',content:'不追高'},{'X-App-Request':''})).status,403);
  const savedRule=await (await a.call('/api/knowledge',{title:'低吸方案',content:'不追高，入场前有退出条件。',constraints:{requireExit:true,maxPositionPct:15}})).json();
  assert.ok(savedRule.baseId);assert.equal(savedRule.task,null);assert.equal(savedRule.indexing,'unavailable');
  assert.equal((await a.call('/api/knowledge',{baseId:savedRule.baseId,title:'低吸方案 v2',content:'等待回调',constraints:{requireExit:true}})).status,201);
  const versions=await (await a.call('/api/knowledge/'+savedRule.baseId)).json();assert.equal(versions.versions.length,2);assert.equal(versions.versions[1].constraints.maxPositionPct,15);
  assert.equal((await b.call('/api/knowledge/'+savedRule.baseId)).status,404);
  assert.equal((await b.call('/api/knowledge',{baseId:savedRule.baseId,title:'盗用',content:'修改'})).status,404);
  assert.deepEqual((await (await b.call('/api/knowledge')).json()).bases,[]);
  assert.equal((await a.call('/api/admin/overview')).status,403);
  assert.equal((await a.call('/api/auth/profile',{nickname:'hacked'},{Origin:'https://other.example'})).status,403);
  assert.equal((await a.call('/api/auth/profile',{nickname:'hacked'},{'X-App-Request':''})).status,403);
  assert.equal((await a.call('/api/auth/profile',{nickname:'Alice 2'})).status,200);
  const conversationId=randomUUID();response=await a.call('/api/research/chat',{question:'hello',conversationId,ownerId:'fake'});assert.equal(response.status,202);const job=await response.json();assert.equal(job.ownerId,alice.id);
  assert.equal((await a.call('/api/research/jobs/'+job.id)).status,200);
  for(const suffix of ['', '/events'])assert.equal((await b.call('/api/research/jobs/'+job.id+suffix)).status,404);
  assert.equal((await b.call('/api/research/jobs/'+job.id+'/cancel',{})).status,404);
  assert.equal((await b.call('/api/research/conversations/'+conversationId)).status,404);
  assert.equal((await b.call('/api/research/chat',{question:'steal',conversationId})).status,404);
  assert.equal((await b.call('/api/research/analysis',{symbol:'000001',capital:100000,riskPct:0.5,asOf:'2026-12-10',question:'steal',conversationId})).status,404);
  assert.equal((await a.call('/api/research/conversations/'+legacyConversation)).status,404);assert.equal((await a.call('/api/research/jobs/'+legacyJob)).status,404);
  assert.deepEqual((await (await b.call('/api/research/conversations')).json()).conversations,[]);assert.deepEqual((await (await b.call('/api/research/jobs?kind=analysis')).json()).jobs,[]);
  const seed=new ResearchStore(path.join(directory,'research.sqlite'));const backtest=seed.create('backtest',{symbol:'000001'},alice.id);seed.update(backtest,'completed',{});seed.close();assert.equal((await b.call('/api/research/jobs/'+backtest)).status,404);
  const rawToken=a.cookie.split('=')[1];assert.equal(db.prepare('SELECT count(*) AS n FROM sessions WHERE token_hash=?').get(rawToken).n,0);
  assert.ok((await (await a.call('/api/auth/usage')).json()).events.some(e=>e.action==='chat'));
  assert.ok(!(await (await b.call('/api/auth/usage')).json()).events.some(e=>e.action==='chat'&&e.status<400));
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(alice.id);assert.equal((await a.call('/api/admin/overview')).status,200);assert.equal((await (await a.call('/api/admin/overview')).json()).users,2);
  const members=await (await a.call('/api/admin/users?search=Alice')).json();assert.equal(members.users.length,1);assert.equal(members.users[0].password,undefined);
  const log=await (await a.call('/api/admin/usage')).json();assert.ok(log.events.length>0);assert.ok(!JSON.stringify(log).includes(original));
  assert.equal((await (await a.call('/api/admin/jobs')).json()).jobs.length,2);
  await stop();launch();await ready();assert.equal((await (await a.call('/api/auth/me')).json()).user.nickname,'Alice 2');
  const persisted=await (await a.call('/api/knowledge')).json();assert.equal(persisted.bases[0].id,savedRule.baseId);assert.equal(persisted.bases[0].latest_number,2);assert.equal(persisted.bases[0].active_version,null);
  const other=client();assert.equal((await other.call('/api/auth/login',{phone,password:original})).status,200);
  assert.equal((await a.call('/api/auth/logout-others',{})).status,200);assert.equal((await other.call('/api/research/conversations')).status,401);
  const replay=client();replay.cookie=a.cookie;assert.equal((await a.call('/api/auth/logout',{})).status,200);assert.equal((await replay.call('/api/research/conversations')).status,401);
  const token=b.cookie.split('=')[1];db.prepare('UPDATE sessions SET expires_at=0 WHERE token_hash=?').run(createHash('sha256').update(token).digest('hex'));assert.equal((await b.call('/api/research/conversations')).status,401);
  for(let i=0;i<31;i++)response=await guest.call('/api/auth/login',{phone:'13800000003',password:'wrong'});assert.equal(response.status,429);
  await stop();launch(true);await ready();
  assert.equal((await guest.call('/api/auth/code',{phone,purpose:'login'})).status,404);
  assert.equal((await guest.call('/api/auth/login',{phone,code:'111111'})).status,400);
  assert.equal((await (await guest.call('/api/auth/capabilities')).json()).passwordLogin,true);
  const before=db.prepare('SELECT id FROM users WHERE phone=?').get(phone);
  const password=randomUUID();
  const setPassword=value=>execFileSync(process.execPath,['--input-type=module','-e',
    `import {resetPassword} from './server/modules/auth/reset.ts'; import {readFileSync} from 'node:fs'; await resetPassword(process.argv[1],readFileSync(0,'utf8'));`,phone],{env,input:value});
  setPassword(password);
  assert.equal((await guest.call('/api/auth/login',{phone,password:'wrong'})).status,401);
  const login=await guest.call('/api/auth/login',{phone,password});
  assert.equal((await login.json()).user.id,before.id);
  assert.match(login.headers.get('set-cookie'),/Secure/);
  setPassword(randomUUID());
  assert.equal((await (await guest.call('/api/auth/me')).json()).user,null);
 }finally{if(processHandle&&processHandle.exitCode===null)await stop();db?.close();rmSync(directory,{recursive:true,force:true});}
});
