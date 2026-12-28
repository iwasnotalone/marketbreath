import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {NestFactory} from '@nestjs/core';
import {PGlite} from '@electric-sql/pglite';



test('PG password-only Nest registration, session, change and reset',async t=>{
  process.env.AGENT_STACK='postgres';
  const {AuthModule}=await import('./modules/auth/auth.module.ts');
  const {pool}=await import('./platform/db.mjs');
  const {redis}=await import('./platform/redis.mjs');
  const {sessionUser,auditUsage}=await import('./platform/auth.mjs');
  const db=new PGlite();
  t.after(()=>db.close());
  const schema=await readFile(new URL('./platform/schema.sql',import.meta.url),'utf8');
  await db.exec(schema);
  await db.exec('ALTER TABLE app_users DROP COLUMN IF EXISTS password_hash');
  const phone='13900000001',password=randomUUID(),id=randomUUID();
  await db.query('INSERT INTO app_users(id,phone,nickname) VALUES($1,$2,$3)',[id,phone,'fixture']);
  await db.exec(schema);
  await db.exec(schema);
  t.mock.method(pool,'query',async(sql,args)=>{
    const result=await db.query(sql,args);
    return {...result,rowCount:result.rows.length};
  });
  t.mock.method(pool,'connect',async()=>({query:pool.query,release(){}}));
  let count=1;
  const keys=[];
  Object.defineProperties(redis,{isOpen:{value:true},isReady:{value:true},
    withAbortSignal:{value:()=>({eval:async(_,options)=>{keys.push(options.keys[0]);return count;}})}});
  process.env.NODE_ENV='production';
  process.env.OTP_MODE='mock';
  const app=await NestFactory.create(AuthModule,{logger:false,abortOnError:false});
  t.after(()=>app.close());
  app.use(auditUsage);
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl();
  const request=(path,body,cookie='')=>fetch(`${url}/api/auth/${path}`,{
    method:body?'POST':'GET',headers:{cookie,'Content-Type':'application/json','X-App-Request':'stock-web'},body:JSON.stringify(body)});
  const login=body=>request('login',body);
  assert.equal((await (await request('capabilities')).json()).passwordLogin,true);
  assert.equal((await login({phone,code:'111111'})).status,400);
  assert.equal((await login({phone,password})).status,401);
  const {resetPassword}=await import('./modules/auth/reset.ts');
  await assert.rejects(resetPassword('13900000002',password));
  await db.query("UPDATE app_users SET role='admin' WHERE id=$1",[id]);
  assert.deepEqual(await (await request('register',{phone,password})).json(),{ok:true});
  assert.equal((await login({phone,password})).status,401);
  await resetPassword(phone,password);
  for(const body of [{phone,password:'wrong'},{phone:'13900000002',password}]){
    const denied=await login(body);
    assert.equal(denied.status,401);
    assert.deepEqual(await denied.json(),{error:'手机号或密码错误'});
  }
  count=31;
  assert.equal((await login({phone,password})).status,429);
  assert.ok(keys.at(-1).endsWith(':'+phone));
  assert.equal((await db.query('SELECT * FROM app_sessions')).rows.length,0);
  count=1;
  const response=await login({phone,password});
  assert.equal(response.status,200);
  const cookie=response.headers.get('set-cookie');
  assert.match(cookie,/Secure/);
  assert.match(cookie,/HttpOnly/);
  const result=await response.json();
  assert.equal(result.user.id,id);
  assert.doesNotMatch(JSON.stringify(result),/password|scrypt:/i);
  assert.deepEqual(await (await request('me',undefined,cookie)).json(),result);
  assert.equal('password_hash' in await sessionUser({headers:{cookie}}),false);
  process.env.NODE_ENV='development';
  assert.equal(result.user.role,'admin');
  assert.equal((await (await request('capabilities')).json()).passwordLogin,true);
  assert.equal((await request('code',{phone})).status,404);
  const fresh={phone:'13900000002',password:'12345678'};
  assert.equal((await request('register',{...fresh,role:'admin'})).status,400);
  const created=await request('register',fresh);
  assert.equal(created.status,200);
  assert.equal(created.headers.get('set-cookie'),null);
  const regular=await login(fresh);
  assert.equal((await regular.json()).user.role,'user');
  const change={currentPassword:password,newPassword:'abcdefgh'};
  assert.equal((await request('change-password',change,cookie)).status,200);
  assert.equal((await login({phone,password})).status,401);
  assert.deepEqual(await (await request('me',undefined,cookie)).json(),{user:null});
  const active=await login({phone,password:change.newPassword});
  assert.equal(active.status,200);
  const {sessions}=await import('./modules/auth/postgres-session.repository.ts');
  const stale=await sessions.passwords.findCredential(phone);
  await resetPassword(phone,password);
  assert.equal(await sessions.rotate('old','stale',id,stale.hash),null);
  assert.deepEqual(await (await request('me',undefined,active.headers.get('set-cookie'))).json(),{user:null});
  assert.equal((await db.query('SELECT count(*)::int AS n FROM app_sessions WHERE user_id=$1',[id])).rows[0].n,0);
  assert.ok(await sessionUser({headers:{cookie:regular.headers.get('set-cookie')}}));
});
