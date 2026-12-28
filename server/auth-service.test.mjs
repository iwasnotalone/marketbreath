import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {PGlite} from '@electric-sql/pglite';
import {randomUUID} from 'node:crypto';
import * as compat from './password.mjs';
import {encodePassword,matchesPassword} from './modules/auth/password.ts';
import {passwordLogin} from './modules/auth/auth.service.ts';
import {sqliteRepository} from './modules/auth/sqlite.repository.ts';
import {postgresRepository} from './modules/auth/postgres.repository.ts';

test('password service accepts synthetic pre-port records and preserves named exports',async ()=>{
  const legacy='scrypt:e33c3ebccc793c0e6fcd5e4b317422cc:438e206d568afe04457974c7d18d0cb7cdc66f1efdcf34190adda006889badabd2e91d27d8ab667dd55b2a15c5baec8f93cf1c433cd388aee58306c10af3a0ad';
  assert.equal(compat.encodePassword,encodePassword);
  assert.equal(compat.matchesPassword,matchesPassword);
  assert.equal(await matchesPassword('synthetic-8103',legacy),true);
  for(const stored of [null,undefined,'malformed'])assert.equal(await matchesPassword('synthetic-8103',stored),false);
});

test('password length 8–128 without composition rules',async ()=>{
  for(const value of ['x'.repeat(7),' '.repeat(10),'x'.repeat(129)]){
    await assert.rejects(encodePassword(value),{message:'密码需为 8 至 128 个字符'});
  }
  for(const value of ['12345678','x'.repeat(9)+' ','x'.repeat(128)]){
    const stored=await encodePassword(value);
    assert.match(stored,/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/);
    assert.equal(await compat.matchesPassword(value,stored),true);
  }
});

for(const engine of ['sqlite','postgres'])test(`${engine}: verify then recheck the same credential`,async t=>{
  const sqlite=engine==='sqlite';
  const db=sqlite?new DatabaseSync(':memory:'):new PGlite();
  t.after(()=>db.close());
  const table=sqlite?'users':'app_users', column=sqlite?'password':'password_hash';
  await db.exec(`CREATE TABLE ${table}(id text,phone text,nickname text,role text,created_at text,${column} text)`);
  const body={phone:'13900000001',password:randomUUID()};
  const user={id:'one',phone:body.phone,nickname:'test',role:'user',created_at:'fixture'};
  const values=[...Object.values(user),await encodePassword(body.password)];
  if(sqlite)db.prepare('INSERT INTO users VALUES(?,?,?,?,?,?)').run(...values);
  else await db.query('INSERT INTO app_users VALUES($1,$2,$3,$4,$5,$6)',values);
  const repo=sqlite?sqliteRepository(db):postgresRepository(db);
  assert.deepEqual(await passwordLogin(body,repo,matchesPassword),user);
  assert.equal(await passwordLogin({...body,password:'wrong'},repo,matchesPassword),null);
  let checked=false;
  assert.equal(await passwordLogin({...body,phone:'13900000002'},repo,async (_,hash)=>{
    checked=true;
    assert.equal(hash,undefined);
    return false;
  }),null);
  assert.ok(checked);
  assert.equal(await passwordLogin(body,repo,async (...args)=>{
    const valid=await matchesPassword(...args);
    await db.exec(`UPDATE ${table} SET ${column}=NULL`);
    return valid;
  }),null);
});
