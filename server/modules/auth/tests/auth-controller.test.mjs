import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {NestFactory} from '@nestjs/core';

test('native auth HTTP: write guard, audit attribution, rotation and revocation',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'auth-http-'));
  Object.assign(process.env,{DATA_DIR:dir,AGENT_STACK:'sqlite',NODE_ENV:'test',OTP_MODE:'mock'});
  const {AuthModule}=await import('../auth.module.ts');
  const {auditUsage,authDb}=await import('../sqlite-session.repository.ts');
  const app=await NestFactory.create(AuthModule,{logger:false,abortOnError:false});
  t.after(async()=>{await app.close();authDb.close();rmSync(dir,{recursive:true,force:true});});
  app.use(auditUsage);
  await app.listen(0,'127.0.0.1');
  const url=(await app.getUrl())+'/api/auth/';
  const call=(path,body,cookie='',headers={})=>fetch(url+path,{
    method:body?'POST':'GET',body:JSON.stringify(body),
    headers:{cookie,'Content-Type':'application/json','X-App-Request':'stock-web',...headers}
  });
  const input={phone:'13900000001',password:'12345678'};
  assert.equal((await call('login',input,'',{Origin:'https://other.invalid'})).status,403);
  assert.equal(authDb.prepare('select status from usage_events').get().status,403);
  assert.equal((await call('profile',{})).status,401);
  for(const body of [input,{...input,password:'abcdefgh',nickname:'other'}]){
    const registered=await call('register',body);
    assert.equal(registered.status,200);
    assert.deepEqual(await registered.json(),{ok:true});
    assert.equal(registered.headers.get('set-cookie'),null);
  }
  assert.equal((await call('code',input)).status,404);
  assert.equal((await call('register',{...input,role:'admin'})).status,400);
  const first=await call('login',input);
  assert.equal(first.status,200);
  const cookie=first.headers.get('set-cookie').split(';')[0];
  const second=await call('login',input,cookie);
  assert.equal(second.status,200);
  const current=second.headers.get('set-cookie').split(';')[0];
  assert.deepEqual(await (await call('me',undefined,cookie)).json(),{user:null});
  assert.equal((await (await call('profile',{nickname:'fixture'},current)).json()).user.nickname,'fixture');
  const usage=await call('usage',undefined,current);
  assert.equal(usage.headers.get('cache-control'),'no-store');
  assert.deepEqual((await usage.json()).events.map(x=>x.action),['profile','login','login']);
  const other=(await call('login',input)).headers.get('set-cookie').split(';')[0];
  const change={currentPassword:input.password,newPassword:'87654321'};
  assert.equal((await call('change-password',change)).status,401);
  assert.equal((await call('change-password',change,current,{'X-App-Request':''})).status,403);
  assert.equal((await call('change-password',{...change,currentPassword:'wrong'},current)).status,401);
  assert.equal((await call('change-password',{...change,newPassword:'short'},current)).status,400);
  assert.equal((await call('change-password',change,current)).status,200);
  assert.equal((await call('usage',undefined,other)).status,401);
  assert.equal((await call('login',input)).status,401);
  assert.equal((await call('login',{...input,password:change.newPassword})).status,200);
  assert.equal((await call('usage',undefined,current)).status,401);
});
