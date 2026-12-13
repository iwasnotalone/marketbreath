import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run=promisify(execFile);
test('coordinator validates an empty runtime queue',async()=>{
  const {stdout}=await run(process.execPath,['scripts/agent-coordinator.mjs','validate']);
  assert.match(stdout,/validated 0 task\(s\)/);
});
