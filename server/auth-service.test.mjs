import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {PGlite} from '@electric-sql/pglite';
import {randomUUID} from 'node:crypto';
import {encodePassword,matchesPassword} from './password.mjs';
import {passwordLogin} from './modules/auth/auth.service.ts';
import {sqliteRepository} from './modules/auth/sqlite.repository.ts';
import {postgresRepository} from './modules/auth/postgres.repository.ts';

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
