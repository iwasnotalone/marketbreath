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
  assert.match(run(false, 'start', 'docs'), /active/)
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
  assert.equal(state().results.length, 3)
  assert.notEqual(state().results.at(-1).code, 0)
  assert.ok(state().durationMs >= 0)
})

test('npm shim changes same-size content during verification; log is bounded', t => {
  const { cwd, env, run, write, state } = repo(t, true)
  mkdirSync(join(cwd, '.runtime'))
  env.npm_execpath = join(cwd, '.runtime', 'npm shim.cjs')
  write('.runtime/npm shim.cjs', `require('node:fs').writeFileSync('docs/a.md', 'after!'); console.log('x'.repeat(100000))`)
  write('.runtime/agent-harness.mjs', readFileSync(new URL('./agent-harness.mjs', import.meta.url)))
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
