import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { moduleContext } from './agent-index.mjs'

function repo(t) {
  const cwd = process.cwd()
  const root = mkdtempSync(join(tmpdir(), 'agent-index-'))
  process.chdir(root)
  t.after(() => {
    process.chdir(cwd)
    rmSync(root, { recursive: true, force: true })
  })
  execFileSync('git', ['init', '-q'])
  writeFileSync('.gitignore', '.runtime/\nignored*\n')
}

test('live inventory handles unstaged tracked deletion, untracked addition and rename', t => {
  repo(t)
  writeFileSync('BreadthChart.tsx', 'private content')
  execFileSync('git', ['add', 'BreadthChart.tsx'])
  const query = () => moduleContext('修复广度看板', [])
  assert.deepEqual(query(), ['BreadthChart.tsx'])
  writeFileSync('breadth.test.mjs', '')
  assert.equal(query().length, 2)
  renameSync('BreadthChart.tsx', 'BreadthPanel.tsx')
  assert.deepEqual(query().sort(), ['BreadthPanel.tsx', 'breadth.test.mjs'])
  rmSync('breadth.test.mjs')
  assert.deepEqual(query(), ['BreadthPanel.tsx'])
})

test('changed file and companion lead bounded results; cache contains no secrets or content', t => {
  repo(t)
  for (const path of ['quasar.py', 'test_quasar.py', 'ignored-quasar.py', 'quasar-secret.py', '.env.quasar.js']) {
    writeFileSync(path, 'private content')
  }
  for (let i = 0; i < 20; i++) writeFileSync(`quasar-${i}.py`, '')
  const query = () => moduleContext('', ['quasar.py'])
  const result = query()
  assert.deepEqual(result.slice(0, 2), ['quasar.py', 'test_quasar.py'])
  assert.ok(result.length <= 8)
  const long = Array.from({ length: 8 }, (_, i) => `quasar-${'x'.repeat(80)}-${i}.py`)
  for (const path of long) writeFileSync(path, '')
  assert.ok(JSON.stringify(moduleContext('', long)).length <= 600)
  const cache = '.runtime/harness/module-index.json'
  assert.doesNotMatch(readFileSync(cache, 'utf8'), /secret|ignored|private content|\.env/)
  writeFileSync(cache, '{')
  assert.deepEqual(query(), result)
  assert.deepEqual(moduleContext('unknown', []), [])
})
