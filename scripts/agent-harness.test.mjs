import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

function repo(t, fixture = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'harness test '))
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 4 }))
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^GIT_|^NODE_TEST_CONTEXT/.test(key)) delete env[key]
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  const write = (file, text) => writeFileSync(join(cwd, file), text)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.autocrlf', 'false')
  mkdirSync(join(cwd, 'docs'))
  write('docs/a.md', 'initial\n')
  git('add', 'docs')
  git('commit', '-qm', 'base')
  const run = (ok, ...args) => {
    const cli = fixture ? join(cwd, '.runtime', 'agent-harness.mjs') : fileURLToPath(new URL('./agent-harness.mjs', import.meta.url))
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8', timeout: 30000 })
    assert.equal(result.status, ok ? 0 : 1, result.stderr + result.stdout)
    return result.stderr + result.stdout
  }
  const state = () => JSON.parse(readFileSync(join(cwd, '.runtime/harness/checkpoint.json'), 'utf8'))
  return { git, run, write, state, env, cwd }
}

test('document checks include committed and untracked paths', t => {
  const {git, write, run} = repo(t)
  run(true, 'start', 'docs')
  write('docs/b.md', 'bad  \n')
  run(false, 'finish')
  git('add', 'docs/b.md')
  git('commit', '-qm', 'bad')
  run(false, 'finish')
  write('docs/b.md', 'ok\n')
  git('add', 'docs/b.md')
  git('commit', '-qm', 'fixed')
  run(true, 'finish')
})

test('docs task: isolate active branch and include commits, index, working tree and new paths', t => {
  const { git, run, write, state } = repo(t)
  const base = git('rev-parse', 'HEAD')
  run(true, 'start', 'docs')
  assert.match(run(false, 'start', 'other'), /active/)
  assert.match(run(false, 'finish'), /empty/)
  write('docs/b.md', 'commit\n')
  git('add', 'docs/b.md')
  git('commit', '-qm', 'docs')
  write('docs/a.md', 'edited\n')
  write('docs/c.md', 'index\n')
  git('add', 'docs/c.md')
  write('docs/new file.md', 'new\n')
  run(true, 'check')
  assert.deepEqual(state().files, ['docs/a.md', 'docs/b.md', 'docs/c.md', 'docs/new file.md'])
  assert.equal(state().base, base)
  assert.equal(state().tokens, null)
  git('switch', '-qc', 'other')
  assert.match(run(false, 'finish'), /branch/)
  git('switch', '-q', 'main')
  write('docs/new file.md', 'NEW\n')
  assert.match(run(true, 'resume'), /stale/)
  const before = git('status', '--short', '--', 'docs')
  run(true, 'finish', '--tokens', '123')
  assert.equal(state().status, 'finished')
  assert.equal(state().tokens, 123)
  assert.equal(git('status', '--short', '--', 'docs'), before)
  assert.equal(git('rev-parse', 'HEAD'), state().head)
})

test('finish runs fresh checks and cannot reuse a pass after failure', t => {
  const { run, write, state } = repo(t)
  run(true, 'start', 'docs')
  write('docs/a.md', 'clean\n')
  run(true, 'check')
  write('docs/a.md', 'bad whitespace  \n')
  assert.match(run(false, 'finish'), /failed/)
  assert.equal(state().status, 'failed')
  assert.match(run(true), /error: verification failed: .*check-2.log\s+next: fix failure/)
  assert.equal(state().results.length, 3)
  assert.notEqual(state().results.at(-1).code, 0)
  assert.ok(state().durationMs >= 0)
})

test('npm shim changes same-size content during verification; log is bounded', t => {
  const { cwd, env, run, write, state } = repo(t, true)
  mkdirSync(join(cwd, '.runtime'))
  env.npm_execpath = join(cwd, '.runtime', 'npm shim.cjs')
  write('.runtime/npm shim.cjs', `require('node:fs').writeFileSync('docs/a.md', 'after!'); console.log('x'.repeat(100000)); console.log('# tests 1\\n# pass 1\\n# skipped 0')`)
  write('.runtime/agent-index.mjs', `export const moduleContext = (title, files) => ['INDEX:' + title + ':' + files.join(',')]`)
  write('.runtime/agent-harness.mjs', readFileSync(new URL('./agent-harness.mjs', import.meta.url)))
  for (const name of ['proof','skill-router','team']) write(`.runtime/agent-${name}.mjs`, readFileSync(new URL(`./agent-${name}.mjs`, import.meta.url)))
  write('.runtime/agent-impact.mjs', `export const plan = () => ({level:'S',commands:[['npm','run','test:agents']]})`)
  write('.git/info/exclude', '.runtime/\n')
  run(true, 'start', 'docs')
  write('docs/a.md', 'before')
  assert.match(run(false, 'finish'), /stale/)
  assert.equal(state().status, 'failed')
  assert.equal(readFileSync(join(cwd, state().results[0].log)).length, 65536)
})

test('reject missing token count and a concurrent writer', t => {
  const { cwd, run } = repo(t)
  assert.match(run(false, 'start', 'docs', '--tokens'), /invalid/)
  mkdirSync(join(cwd, '.runtime/harness/lock'), { recursive: true })
  assert.match(run(false, 'start', 'docs'), /busy/)
})
function runner(t, command) {
  const fixture = repo(t, true)
  const { cwd, write } = fixture
  mkdirSync(join(cwd, '.runtime'))
  write('.git/info/exclude', '.runtime/\n')
  write('.runtime/agent-index.mjs', `export const moduleContext = (title, files) => ['INDEX:' + title + ':' + files.join(',')]`)
  write('.runtime/agent-harness.mjs', readFileSync(new URL('./agent-harness.mjs', import.meta.url)))
  for (const name of ['proof','skill-router','team']) write(`.runtime/agent-${name}.mjs`, readFileSync(new URL(`./agent-${name}.mjs`, import.meta.url)))
  write('.runtime/agent-impact.mjs', `export const plan = () => ({level:'M',modules:[],commands:[${JSON.stringify(command)}]})`)
  return fixture
}

for (const [name, command, file, skipped, passed] of [
  ['node', ['node','--test','.runtime/test.cjs'], '.runtime/test.cjs',
    `require('node:test').skip('skip',()=>{})`, `require('node:test')('ok',()=>{})`],
  ['python', ['python','-m','unittest','discover','-s','.runtime'], '.runtime/test_sample.py',
    'import unittest\nclass T(unittest.TestCase):\n @unittest.skip("skip")\n def test_a(self): pass',
    'import unittest\nclass T(unittest.TestCase):\n def test_a(self): pass'],
  ['playwright', ['node','.runtime/playwright/cli.js','test'], '.runtime/playwright/cli.js',
    `console.log('  1 skipped')`, `console.log('  1 passed (2s)')`],
  ['npm', ['npm','run','test:agents'], '.runtime/npm.cjs',
    `console.log('# tests 1\\r\\n# pass 0\\r\\n# skipped 1')`, `console.log('# tests 1\\r\\n# pass 1\\r\\n# skipped 0')`],
]) test(`${name}: zero exit requires executed tests`, t => {
  const { cwd, env, write, run, state } = runner(t, command)
  if (name === 'npm') env.npm_execpath = join(cwd, file)
  if (name === 'playwright') mkdirSync(join(cwd, '.runtime/playwright'))
  run(true, 'start', 'checks')
  write('docs/a.md', 'change')
  for (const text of [skipped, ...(name === 'node' ? [] : [''])]) {
    write(file, text)
    assert.match(run(false, 'finish'), /no executed tests|NO TESTS RAN/)
    if (text || name !== 'python') assert.equal(state().results[0].code, 0)
    assert.equal(state().status, 'failed')
  }
  write(file, passed)
  if (name === 'playwright') run(true, 'check')
  assert.doesNotMatch(run(true, 'finish'), /reused/)
  assert.equal(state().results[0].executed, 1)
})

test('audit is read-only and requires exact finished evidence', t => {
  const { run, git, write, state, cwd } = repo(t)
  const path = '.runtime/harness/checkpoint.json'
  assert.match(run(false, 'audit'), /checkpoint/)
  run(true, 'start', 'docs')
  write('docs/a.md', 'updated')
  run(true, 'check')
  assert.match(run(false, 'audit'), /finished/)
  run(true, 'finish')
  const saved = state()
  assert.match(run(true, 'audit'), /audit passed/)
  assert.deepEqual(state(), saved)
  for (const mutate of [s => s.results.pop(), s => s.results.reverse(), s => s.results[0].code = 1,
    s => s.impact.commands.pop(), s => delete s.fingerprint, s => delete s.results]) {
    const copy = structuredClone(saved)
    mutate(copy)
    write(path, JSON.stringify(copy))
    run(false, 'audit')
    assert.deepEqual(state(), copy)
  }
  write(path, JSON.stringify(saved))
  git('switch', '-qc', 'other')
  assert.match(run(false, 'audit'), /branch/)
  git('switch', '-q', 'main')
  write('docs/a.md', 'UPDATED')
  assert.match(run(false, 'audit'), /stale/)
  write('docs/a.md', 'updated')
  rmSync(join(cwd, saved.results[0].log))
  assert.match(run(false, 'audit'), /evidence/)
  write(saved.results[0].log, '')
  git('commit', '--allow-empty', '-qm', 'new head')
  assert.match(run(false, 'audit'), /HEAD/)
})

test('pstack rechecks local references before reuse and during read-only audit', t => {
  const { cwd, run, write, state } = runner(t, ['git','diff','--check'])
  write('.git/info/exclude', '.runtime/\n.agents/\n')
  const ref = name => `.agents/pstack/skills/${name}/SKILL.ref.md`
  const copy = name => {
    mkdirSync(join(cwd, '.agents/pstack/skills', name), { recursive: true })
    write(ref(name), readFileSync(new URL(`../${ref(name)}`, import.meta.url)))
  }
  const proof = 'principle-prove-it-works'
  const output = run(true, 'start', '新增入口')
  for (const item of [ref('tdd'), 'playbooks/feature.md', 'business-checks.md', ref('interrogate'), ref('unslop')]) {
    assert.ok(output.includes(item), item)
  }
  write('entry.js', 'export const entry = 1')
  assert.ok(run(true, 'resume').includes(ref('tdd')))
  copy('tdd')
  copy(proof)
  assert.match(run(false, 'check'), /principle-test-behavior-not-implementation/)
  copy('principle-test-behavior-not-implementation')
  for (const path of ['.agents/protocols/business-checks.md', '.agents/pstack/skills/poteto-mode/playbooks/feature.md']) {
    mkdirSync(join(cwd, path, '..'), { recursive: true })
    write(path, readFileSync(new URL(`../${path}`, import.meta.url)))
  }
  copy('unslop')
  assert.match(run(false, 'check'), /interrogate/)
  copy('interrogate')
  run(true, 'check')
  rmSync(join(cwd, ref(proof)))
  assert.match(run(false, 'finish'), /principle-prove-it-works/)
  copy(proof)
  assert.match(run(true, 'finish'), /reused/)
  const saved = state()
  run(true, 'audit')
  write(ref('tdd'), '---\nname: wrong\n---\nname: tdd\n')
  assert.match(run(false, 'audit'), /tdd/)
  assert.deepEqual(state(), saved)
})

test('pickup is read-only and finish reuses audited check evidence', t => {
  const { run, state, write } = runner(t, ['git','diff','--check'])
  assert.match(run(true, 'start', 'docs'), /INDEX:docs/)
  write('docs/a.md', 'edited')
  run(true, 'check')
  const saved = state()
  for (const args of [[], ['start', 'docs']]) {
    const output = run(true, ...args)
    assert.match(output, /next: .*finish/)
    assert.match(output, /INDEX:docs:docs\/a.md/)
    assert.deepEqual(state(), saved)
  }
  assert.match(run(true, 'finish', '--tokens', '12'), /reused/)
  assert.deepEqual(state().results, saved.results)
  assert.equal(state().tokens, 12)
  run(true, 'audit')
})

for (const reason of ['--fresh', 'environment', 'log', 'expired', 'title', 'live', 'risk']) {
  test(`finish reruns checks: ${reason}`, t => {
    const { run, write, env, state } = repo(t)
    if (reason === 'live') env.AI_LIVE_TEST = '1'
    run(true, 'start', reason === 'risk' ? 'migration' : 'docs')
    write('docs/a.md', 'updated')
    run(true, 'check')
    const saved = state()
    if (reason === 'environment') env.HARNESS_SAMPLE = 'changed'
    if (reason === 'log') write(saved.results[0].log, 'invalid')
    if (reason === 'expired') saved.checkedAt -= 3600000
    if (reason === 'title') saved.title = 'different'
    write('.runtime/harness/checkpoint.json', JSON.stringify(saved))
    const output = run(true, 'finish', ...(reason === '--fresh' ? ['--fresh'] : []))
    assert.match(output, /git diff --check .*: pass/)
    assert.doesNotMatch(output, /reused/)
    run(true, 'audit')
  })
}

test('start excludes unchanged dirty layers but detects edits, restoration and commits', t => {
  const { run, write, git, state, cwd } = repo(t)
  write('docs/a.md', 'old  \n')
  git('add', 'docs/a.md')
  write('docs/a.md', 'working\n')
  write('docs/old.md', 'prior  \n')
  write('billing.mjs', 'private value')
  const start = run(true, 'start', 'docs')
  assert.doesNotMatch(start, /verify"|private value/)
  assert.match(start, /team /)
  assert.deepEqual(state().files, [])
  write('docs/new.md', 'clean\n')
  run(true, 'check')
  assert.deepEqual(state().files, ['docs/new.md'])
  assert.deepEqual(state().untracked, ['docs/new.md'])
  write('docs/a.md', 'bad  \n')
  git('add', 'docs/a.md')
  write('docs/a.md', 'working\n')
  assert.match(run(false, 'finish'), /verification failed/)
  assert.deepEqual(state().files, ['docs/a.md', 'docs/new.md'])
  write('docs/a.md', 'old  \n')
  git('add', 'docs/a.md')
  write('docs/a.md', 'working\n')
  write('docs/old.md', 'later  \n')
  assert.match(run(false, 'finish'), /untracked document/)
  rmSync(join(cwd, 'docs/old.md'))
  git('restore', '--staged', '--worktree', 'docs/a.md')
  run(true, 'check')
  assert.deepEqual(state().files, ['docs/a.md', 'docs/new.md', 'docs/old.md'])
  write('docs/a.md', 'old  \n')
  git('add', 'docs/a.md')
  git('commit', '-qm', 'old change')
  write('docs/a.md', 'working\n')
  assert.match(run(false, 'finish'), /verification failed/)
})

test('replace archives only failed tasks and legacy tasks retain full scope', t => {
  const { run, write, state, cwd } = repo(t)
  const path = '.runtime/harness/checkpoint.json'
  write('docs/a.md', 'old  \n')
  run(true, 'start', 'old')
  assert.match(run(false, 'start', '--replace', 'new'), /failed/)
  const legacy = state()
  delete legacy.baseline
  write(path, JSON.stringify(legacy))
  assert.match(run(false, 'check'), /verification failed/)
  const failed = state()
  assert.match(run(false, 'start', 'new'), /active/)
  const archive = run(true, 'start', '--replace', 'new').match(/archived: (.+)/)[1]
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, archive), 'utf8')), failed)
  assert.deepEqual(state().files, [])
  assert.equal(state().title, 'new')
})
