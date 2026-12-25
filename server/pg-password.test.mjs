import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {encodePassword} from './password.mjs';
import {pool} from './platform/db.mjs';
import {redis} from './platform/redis.mjs';
import router,{sessionUser} from './platform/auth.mjs';

test('PG production password login, session and development OTP',async t=>{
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
  let count=1;
  const keys=[];
  Object.defineProperties(redis,{isOpen:{value:true},isReady:{value:true},
    withAbortSignal:{value:()=>({eval:async(_,options)=>{keys.push(options.keys[0]);return count;}})}});
  process.env.NODE_ENV='production';
  process.env.OTP_MODE='mock';
  const app=express();
  app.use(express.json(),router);
  app.use((err,req,res,next)=>res.status(err.status|| (err.name==='ZodError'?400:500)).json({error:err.message}));
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await new Promise(resolve=>server.once('listening',resolve));
  const request=(path,body,cookie='')=>fetch(`http://127.0.0.1:${server.address().port}/${path}`,{
    method:body?'POST':'GET',headers:{cookie,'Content-Type':'application/json','X-App-Request':'stock-web'},body:JSON.stringify(body)});
  const login=body=>request('login',body);
  assert.equal((await (await request('capabilities')).json()).passwordLogin,true);
  assert.equal((await login({phone,code:'111111'})).status,400);
  assert.equal((await login({phone,password})).status,401);
  await db.query('UPDATE app_users SET password_hash=$1 WHERE id=$2',[await encodePassword(password),id]);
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
  assert.equal((await (await request('capabilities')).json()).passwordLogin,false);
  assert.equal((await login({phone:'13900000002',code:'111111'})).status,201);
});
