import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { moduleContext } from './agent-index.mjs'

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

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

test('JS/TS local static imports rank direct dependencies ahead of weak keyword hits', t => {
  repo(t)
  write('src/AnalysisPage.tsx',
    "import { BreadthChart } from './components/BreadthChart'\n" +
    "import './format'\nexport { x } from './re-export'\nimport './side-effect'\n")
  write('src/components/BreadthChart.tsx', '')
  write('src/format.ts', '')
  write('src/re-export.ts', '')
  write('src/side-effect.ts', '')
  write('src/analysis-utils.ts', '') // weak: shares the 'analysis' word only
  const result = moduleContext('', ['src/AnalysisPage.tsx'])
  assert.equal(result[0], 'src/AnalysisPage.tsx')
  const weak = result.indexOf('src/analysis-utils.ts')
  assert.ok(weak > -1, 'weak keyword hit still surfaces')
  for (const dep of ['src/components/BreadthChart.tsx', 'src/format.ts', 'src/re-export.ts', 'src/side-effect.ts']) {
    assert.ok(result.indexOf(dep) > -1, `${dep} present`)
    assert.ok(result.indexOf(dep) < weak, `${dep} ranks ahead of weak keyword hit`)
  }
})

test('Python sibling and relative imports rank direct dependencies ahead of weak keyword hits', t => {
  repo(t)
  write('scripts/research_worker.py',
    "from .collect import collect_quotes\nfrom ..shared import util\n" +
    "import helper\nfrom market import quotes\nfrom . import sibling_only\n")
  write('scripts/collect.py', '')
  write('shared/__init__.py', '')
  write('scripts/helper.py', '')
  write('scripts/market.py', '')
  write('scripts/sibling_only.py', '')
  write('scripts/research-notes.py', '') // weak: shares the 'research' word only
  const result = moduleContext('', ['scripts/research_worker.py'])
  assert.equal(result[0], 'scripts/research_worker.py')
  const weak = result.indexOf('scripts/research-notes.py')
  assert.ok(weak > -1, 'weak keyword hit still surfaces')
  for (const dep of ['scripts/collect.py', 'shared/__init__.py', 'scripts/helper.py', 'scripts/market.py', 'scripts/sibling_only.py']) {
    assert.ok(result.indexOf(dep) > -1, `${dep} present`)
    assert.ok(result.indexOf(dep) < weak, `${dep} ranks ahead of weak keyword hit`)
  }
})

test('traversal-escaping imports are ignored and reads stay bounded', t => {
  repo(t)
  write('src/App.tsx', "import '../../outside'\nimport './safe'\n")
  write('src/safe.ts', '')
  write('outside.ts', '') // '../../outside' escapes repo root and must not resolve
  const result = moduleContext('', ['src/App.tsx'])
  assert.equal(result[0], 'src/App.tsx')
  assert.ok(result.includes('src/safe.ts'))
  assert.ok(!result.includes('outside.ts'), 'escaping import is not resolved')
  for (const p of result) assert.ok(!p.startsWith('..'), 'no out-of-repo path returned')
  // A huge changed file (imports only near the top) still resolves without reading the whole body.
  write('src/Big.tsx', "import './near'\n//" + 'x'.repeat(1024 * 1024))
  write('src/near.ts', '')
  const big = moduleContext('', ['src/Big.tsx'])
  assert.equal(big[0], 'src/Big.tsx')
  assert.ok(big.includes('src/near.ts'))
})

test('symlinked changed files are skipped without reading through', t => {
  repo(t)
  writeFileSync('real.ts', "import './leak'\n")
  writeFileSync('leak.ts', '')
  let linked = true
  try { symlinkSync('real.ts', 'link.ts') } catch { linked = false }
  if (!linked) { t.skip('symlinks unavailable on this platform'); return }
  const result = moduleContext('', ['link.ts'])
  assert.ok(!result.includes('leak.ts'), 'symlink target content is never read')
})

test('import scan does not persist changed-file content to the index cache', t => {
  repo(t)
  write('src/App.tsx', "import './dep'\nconst token = 'sup3r-secret-value-42'\n")
  write('src/dep.ts', '')
  const result = moduleContext('', ['src/App.tsx'])
  assert.ok(result.includes('src/dep.ts'))
  assert.doesNotMatch(readFileSync('.runtime/harness/module-index.json', 'utf8'), /sup3r-secret-value-42/)
})
