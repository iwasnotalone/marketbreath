import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync as write, symlinkSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { captureRed, captureGreen, validatePair } from './agent-proof.mjs'

function fixture(t) {
  const cwd = process.cwd()
  const root = mkdtempSync(join(tmpdir(), 'proof-'))
  process.chdir(root)
  t.after(() => {
    process.chdir(cwd)
    rmSync(root, { recursive: true, force: true })
  })
  mkdirSync('scripts')
  write('state', 'red')
  return { title: 'proof', branch: 'task', base: 'abc', startedAt: Date.now() }
}

const node = `import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const state = readFileSync('state', 'utf8')
test('other', () => {})
test('target', {skip: state === 'skip'}, () => assert.equal(state, 'green'))`
const python = `import unittest, pathlib
state = pathlib.Path('state').read_text()
class Case(unittest.TestCase):
    def test_other(self): pass
    @unittest.skipIf(state == 'skip', 'disabled')
    def test_target(self): self.assertEqual(state, 'green')`

for (const [file, source] of [['scripts/a.test.mjs', node], ['scripts/test_a.py', python]]) {
  test(`${file}: only unchanged assertion-to-pass pairs count`, t => {
    const task = fixture(t)
    write(file, source)
    const red = captureRed(task, file)
    write('state', 'skip')
    assert.throws(() => captureGreen(task, red))
    write('state', 'green')
    write(file, source + '\n')
    assert.throws(() => captureGreen(task, red))
    write(file, source)
    const green = captureGreen(task, red)
    const pair = JSON.parse(JSON.stringify([red, green]))
    assert.equal(validatePair(task, ...pair), true)
    assert.throws(() => validatePair({ ...task, startedAt: 0 }, ...pair))
    assert.throws(() => validatePair(task, red, { ...green, file: 'other.test.mjs' }))
    write(file, source + '\n')
    assert.throws(() => validatePair(task, ...pair))
    write(file, source)
    assert.ok(statSync(red.log).size <= 65536)
    write(red.log, 'tampered')
    assert.throws(() => validatePair(task, ...pair))
  })
}
test('rejects empty, skipped, broken, fake and non-assertion runs', t => {
  const task = fixture(t)
  for (const body of ['', 'syntax error', `import './missing.mjs'`, `test.skip('x', () => {})`,
    `test('x', () => { throw Error('AssertionError') })`, `test('x', () => {})`,
    `console.log('\\nPROOF:[["fake","fail"]]'); process.exit(1)`]) {
    write('x.test.mjs', `import test from 'node:test'; ${body}`)
    assert.throws(() => captureRed(task, 'x.test.mjs'), body)
  }
  for (const body of ['', 'assert False', 'import missing_proof_dependency', 'syntax error',
    'import unittest\nclass T(unittest.TestCase):\n def test_error(self): raise RuntimeError()']) {
    write('scripts/test_x.py', body)
    assert.throws(() => captureRed(task, 'scripts/test_x.py'))
  }
})

test('rejects traversal, options, junctions and linked log directory', t => {
  const task = fixture(t)
  write('scripts/a.test.mjs', node)
  symlinkSync(resolve('scripts'), 'linked', 'junction')
  for (const file of ['scripts/../scripts/a.test.mjs', resolve('scripts/a.test.mjs'),
    'scripts\\a.test.mjs', '--test.test.mjs', 'linked/a.test.mjs', 'scripts/*.test.mjs']) {
    assert.throws(() => captureRed(task, file))
  }
  symlinkSync(resolve('scripts'), '.runtime', 'junction')
  assert.throws(() => captureRed(task, 'scripts/a.test.mjs'))
})

test('Python selects exactly one file, not nested packages', t => {
  const task = fixture(t)
  mkdirSync('scripts/pkg')
  write('scripts/pkg/__init__.py', 'raise RuntimeError()')
  write('scripts/test_a.py', python)
  captureRed(task, 'scripts/test_a.py')
})
test('rejects class setup failures and lookalike assertion codes', t => {
  const task = fixture(t)
  write('scripts/test_a.py', `import unittest
class T(unittest.TestCase):
    @classmethod
    def setUpClass(cls): assert False
    def test_ok(self): pass`)
  assert.throws(() => captureRed(task, 'scripts/test_a.py'))
  write('x.test.mjs', `import test from 'node:test'
test('x', () => { throw Object.assign(Error(), {code:'ERR_ASSERTION'}) })`)
  assert.throws(() => captureRed(task, 'x.test.mjs'))
})
