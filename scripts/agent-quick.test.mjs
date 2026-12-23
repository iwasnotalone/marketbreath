import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'

test('quick CLI checks staged changes, protects other edits and logs only on pass',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'quick-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const env={...process.env}
  for(const k of Object.keys(env))if(/^GIT_|^NODE_TEST_CONTEXT/.test(k))delete env[k]
  const git=(...args)=>execFileSync('git',args,{cwd,env,stdio:'pipe'})
  const write=(file,text)=>writeFileSync(join(cwd,file),text+'\n')
  const log=()=>readFileSync(join(cwd,'CHANGELOG.md'),'utf8')
  const run=ok=>{
    const r=spawnSync(process.execPath,[fileURLToPath(new URL('./agent-harness.mjs',import.meta.url)),'quick','按钮颜色'],{cwd,env,encoding:'utf8'})
    assert.equal(r.status,ok?0:1,r.stderr)
    assert.match(ok?r.stdout:r.stderr,ok?/S quick/:/escalate/)
  }
  mkdirSync(join(cwd,'src'))
  git('init','-q');git('config','core.autocrlf','false')
  const css='src/a.css',ui='src/A.tsx',tsx='const a=<button onClick={buy}>买入</button>'
  write(css,'.a{color:#111;padding:2px}');write(ui,tsx);write('README.md','old');write('CHANGELOG.md','# 变更日志');write('api.js','old')
  git('add','.');git('-c','user.name=test','-c','user.email=test@example.invalid','commit','-qm','base')
  const before=log()
  const extra='src/Extra.tsx',sheet='src/b.css'
  write(extra,'const x=<option>原值</option>');write(sheet,'.x{background:url(logo.png);gap:1px}')
  git('add',extra,sheet);git('-c','user.name=test','-c','user.email=test@example.invalid','commit','-qm','extra')
  for(const [f,v] of [[sheet,'.x{background:#fff;gap:1px}'],[sheet,'.x{background:url(logo.png);gap:1px 2px 3px}'],[extra,'const x=<option>新值</option>']]){
    write(f,v);git('add',f);run(false);git('restore','--staged','--worktree',f)
  }
  for(const [file,text] of [[css,'.a{display:none}'],[css,'.a{color:url(bad);padding:2px}'],[ui,tsx.replace('buy','sell')],[ui,tsx.replace('买入','{buy()}')],['api.js','new'],['README.md','line\n'.repeat(70)]]){
    write(file,text);git('add',file);run(false);git('restore','--staged','--worktree',file);assert.equal(log(),before)
  }
  write('api.js','unrelated');write(css,'.a{color:#e60012;padding:4px}');write(ui,tsx.replace('买入','确认买入'));git('add',css,ui)
  write(css,'invalid');run(false);git('restore',css)
  run(true);assert.match(log(),/按钮颜色/);assert.match(log(),/src\/A.tsx/);assert.doesNotMatch(log(),/api.js/)
  const result=log();run(false);assert.equal(log(),result)
  git('restore','--staged','--worktree',css,ui,'CHANGELOG.md');write('README.md','new');git('add','README.md');run(true)
})
