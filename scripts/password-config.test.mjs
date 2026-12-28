import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync,mkdtempSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('reset requires a terminal and rejects extra arguments before opening storage',()=>{
  for(const args of [[],['extra']]){
    const dir=mkdtempSync(join(tmpdir(),'reset087-'));
    const result=spawnSync(process.execPath,['scripts/set-password.mjs','13900000087',...args],{env:{...process.env,AGENT_STACK:'sqlite',DATA_DIR:dir},input:'synthetic-only\n',encoding:'utf8'});
    assert.notEqual(result.status,0);
    assert.doesNotMatch(result.stdout+result.stderr,/synthetic-only/);
    assert.equal(existsSync(join(dir,'auth.sqlite')),false);
  }
});
test('native startup and strategy verification do not enable bypass',()=>{
  for(const file of ['native-env.mjs','verify-strategy-knowledge.mjs']) assert.ok(!/OTP_MODE:|111111/.test(readFileSync(new URL(file,import.meta.url),'utf8')));
});
