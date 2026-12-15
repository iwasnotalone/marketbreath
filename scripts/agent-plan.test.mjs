import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {parse} from 'yaml';

test('plan checks all criteria, commands, scopes and dependencies before importing once',async t=>{
  const runtime=await mkdtemp(path.join(tmpdir(),'dev-spec-'));
  t.after(()=>rm(runtime,{recursive:true,force:true}));
  const file=path.join(runtime,'spec.yaml');
  const tasks=path.join(runtime,'tasks');
  const source=parse(await readFile('specs/dev-049.yaml','utf8'));
  const run=(...args)=>execFileSync(process.execPath,['scripts/agent-coordinator.mjs',...args],
    {encoding:'utf8',stdio:'pipe',env:{...process.env,AGENT_RUNTIME:runtime}});
  for (const [change,error] of [
    [s=>s.acceptance['AC-05']='missing',/uncovered/],
    [s=>s.tasks[0].covers=['AC-09'],/unknown criterion/],
    [s=>s.tasks[1].dependencies=['TASK-4904'],/cycle/],
    [s=>s.tasks[3].writeScope=['server/index.mjs'],/outside role/],
    [s=>s.tasks[3].writeScope.push('scripts/agent-BOARD.mjs'),/duplicate path/],
    [s=>s.tasks[1].validation=['npm run build && echo ok'],/unsupported/]
  ]){
    const spec=structuredClone(source);
    change(spec);
    await writeFile(file,JSON.stringify(spec));
    assert.throws(()=>run('plan',file),error);
    assert.deepEqual(await readdir(tasks),[]);
  }
  run('plan','specs/dev-049.yaml');
  assert.throws(()=>run('plan','specs/dev-049.yaml'),/duplicate/);
  assert.equal((await readdir(tasks)).length,4);
  assert.match(run('brief','TASK-4901'),/AC-01/);
  assert.doesNotMatch(run('ready'),/TASK-4904/);
});
