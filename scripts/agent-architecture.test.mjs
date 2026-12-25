import test from 'node:test'
import assert from 'node:assert/strict'
import { checkArchitecture } from './agent-architecture.mjs'

const change = (file, after, before = null) => ({ file, before, after })

test('commented dynamic imports still cross layers', () => {
  assert.equal(checkArchitecture([change('src/a.ts', `import(/* comment */ '../server/api')`)]).errors.length, 1)
})

test('optional runtime packages require a decision', () => {
  assert.equal(checkArchitecture([change('package.json', '{"optionalDependencies":{"native":"1"}}')]).errors.length, 1)
})

test('only new relative cross-layer edges block, in either direction', () => {
  const old = "import '../server/legacy'"
  const { errors } = checkArchitecture([
    change('src/a.ts', `${old}\n// import '../server/comment'\nimport './local'`, old),
    change('src/ui/b.tsx', "export { b } from\n '../../server/b'"),
    change('server/api.ts', "require('../src/x'); import('../src/y')"),
  ])
  assert.equal(errors.length, 3)
  assert.match(errors.join(' '), /server\/b.*src\/x.*src\/y/)
})

const decision = '选择：A\n替代：B\n影响：C\n回退：D'
const doc = 'docs/decisions/test.md'
for (const risk of [change('package.json', '{"dependencies":{"new":"1"}}', '{}'),
  change('server/platform/migrations/001.sql', '')]) {
  test(`${risk.file} requires one changed complete decision`, () => {
    for (const invalid of [change(doc, decision, decision), change(doc, decision.replace('B', '  ')),
      change('docs/test.md', decision)]) {
      assert.match(checkArchitecture([risk, invalid]).errors.join(), /docs\/decisions/)
    }
    assert.deepEqual(checkArchitecture([risk, change(doc, decision, 'draft')]).errors, [])
  })
}

test('version changes, dev dependencies and migration edits need no decision', () => {
  assert.deepEqual(checkArchitecture([
    change('package.json', '{"dependencies":{"x":"2"},"devDependencies":{"y":"1"}}', '{"dependencies":{"x":"1"}}'),
    change('server/platform/migrations/001.sql', 'select 2', 'select 1'),
  ]).errors, [])
})

test('warn only on new backend JS and newly introduced route SQL', () => {
  const sql = "db.query('SELECT * FROM t')"
  const result = checkArchitecture([
    change('server/platform/routes.mjs', sql + '\nrun()', sql),
    change('server/platform/billing-routes.ts', sql),
    change('server/api.js', sql), change('src/api.js', sql),
  ])
  assert.deepEqual(result.errors, [])
  assert.equal(result.warnings.length, 2)
  assert.match(result.warnings.join(), /SQL/)
  assert.match(result.warnings.join(), /TypeScript/)
})
