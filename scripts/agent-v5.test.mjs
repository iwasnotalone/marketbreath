import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {mkdtempSync,writeFileSync,readFileSync,rmSync,mkdirSync,copyFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

function fixture(t){
  const cwd=mkdtempSync(join(tmpdir(),'harness-v5-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const write=(f,s)=>writeFileSync(join(cwd,f),s)
  for(const name of ['.runtime','scripts','server'])mkdirSync(join(cwd,name))
  write('.gitignore','.runtime/\n')
  write('server/billing.mjs','export default 0\n')
  for (const name of ['unslop','interrogate','statechart','principle-fix-root-causes','tdd','how','principle-prove-it-works']) {
    const dir = `.agents/pstack/skills/${name}`
    mkdirSync(join(cwd,dir),{recursive:true})
    copyFileSync(new URL(`../${dir}/SKILL.ref.md`,import.meta.url),join(cwd,dir,'SKILL.ref.md'))
  }
  for (const path of ['.agents/protocols/business-checks.md', '.agents/pstack/skills/poteto-mode/playbooks/investigation.md', '.agents/pstack/skills/poteto-mode/playbooks/bug-fix.md']) {
    mkdirSync(join(cwd,path,'..'),{recursive:true})
    copyFileSync(new URL(`../${path}`,import.meta.url),join(cwd,path))
  }
  const env={...process.env}
  for(const key of Object.keys(env))if(/^GIT_|^NODE_TEST_CONTEXT/.test(key))delete env[key]
  const git=(...args)=>execFileSync('git',args,{cwd,env})
  git('init','-q'); git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@localhost','commit','-qm','base')
  for(const name of ['harness','proof','skill-router','team'])copyFileSync(new URL(`./agent-${name}.mjs`,import.meta.url),join(cwd,`.runtime/agent-${name}.mjs`))
  write('.runtime/agent-index.mjs','export const moduleContext=()=>[]')
  write('.runtime/agent-impact.mjs',`export const plan=()=>({modules:[],level:'M',commands:[['git','diff','--check']]})`)
  write('scripts/agent-boundaries.test.mjs',`import test from 'node:test';test('guard',()=>{})`)
  const run=(ok,...args)=>{
    const r=spawnSync(process.execPath,['.runtime/agent-harness.mjs',...args],{cwd,env,encoding:'utf8'})
    assert.equal(r.status,ok?0:1,r.stdout+r.stderr);return r.stdout+r.stderr
  }
  return {write,run,state:()=>JSON.parse(readFileSync(join(cwd,'.runtime/harness/checkpoint.json'),'utf8'))}
}
test('V5: no bypass via check reuse, green is bound to red, audit fails on corruption',t=>{
  const {write,run,state}=fixture(t)
  const output=run(true,'start','fix billing bug')
  assert.match(output,/systematic-debugging/)
  const team=JSON.parse(output.split(/\r?\n/).find(line=>line.startsWith('team ')).slice(5))
  assert.equal(team.mode,'parallel')
  assert.equal(team.afterImplementation.length,2)
  const file='server/billing.test.mjs'
  write(file,`import test from 'node:test';import assert from 'node:assert/strict';import n from './billing.mjs';test('price',()=>assert.equal(n,1))`)
  assert.match(run(false,'finish'),/diagnose/)
  run(true,'diagnose','price is zero','wrong default price')
  write('server/billing.mjs','export default 1\n')
  assert.match(run(false,'finish'),/red/)
  assert.match(run(false,'red',file),/precede/)
  write('server/billing.mjs','export default 0\n')
  run(true,'red',file)
  write('server/billing.mjs','export default 1\n')
  run(true,'finish');run(true,'audit')
  assert.equal(state().delivery,'checks-passed')
  assert.ok(state().green)
  write('.runtime/harness/checkpoint.json',JSON.stringify({...state(),red:null}))
  assert.match(run(false,'audit'),/red/)
})
test('V5: docs do not require diagnosis or red; failed runtime does not certify deployment',t=>{
  const {write,run,state}=fixture(t)
  run(true,'start','docs');write('README.md','notes\n');run(true,'finish')
  assert.equal(state().delivery,'checks-passed')
  assert.match(run(false,'runtime','https://example.invalid'),/port/)
  assert.equal(state().delivery,'checks-passed')
})
