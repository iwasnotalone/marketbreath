import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('SQLite legacy identity, reserved numbers, ambiguous reset and stale issuance',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'password-reset-'));
  const phone='13900000011', reserved='13900000012', ambiguous='13900000013';
  Object.assign(process.env,{DATA_DIR:dir,AGENT_STACK:'sqlite',RESERVED_ADMIN_PHONES:reserved});
  const {sessions,authDb:db}=await import('./modules/auth/sqlite-session.repository.ts');
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const {resetPassword}=await import('./modules/auth/reset.ts');
  const {SessionService}=await import('./modules/auth/session.service.ts');
  const service=new SessionService(sessions);
  const seed=db.prepare("INSERT INTO users(id,username,phone,nickname,password,role,created_at) VALUES(?,?,?,'original','!legacy','admin','fixture')");
  seed.run('old',phone,null);
  const password='12345678';
  for(const number of [phone,reserved]){
    const input={body:{phone:number,password}};
    assert.deepEqual(await service.register(input),{ok:true});
    await assert.rejects(service.login(input,''),{status:401});
  }
  await assert.rejects(resetPassword(reserved,password));
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n,1);
  seed.run('first',ambiguous,null);
  seed.run('second','other',ambiguous);
  await assert.rejects(resetPassword(ambiguous,password));
  assert.equal(db.prepare("SELECT count(*) AS n FROM users WHERE password='!legacy'").get().n,3);
  await resetPassword(phone,password);
  const input={body:{phone,password}};
  const {user,value}=await service.login(input,'');
  assert.deepEqual({...user},{phone,id:'old',nickname:'original',role:'admin',created_at:'fixture'});
  const rotate=sessions.rotate;
  t.mock.method(sessions,'rotate',async(...args)=>{
    // Pause after verification and invalidate the credential before the write.
    await resetPassword(phone,'87654321');
    return rotate(...args);
  });
  await assert.rejects(service.login(input,''),{status:401});
  assert.equal(await service.current(value),null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n,0);
});
