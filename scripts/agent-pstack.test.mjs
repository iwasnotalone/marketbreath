import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as router from './agent-skill-router.mjs'

const ref = name => `.agents/pstack/skills/${name}/SKILL.ref.md`
const sequence = 'principle-sequence-verifiable-units'
const prove = 'principle-prove-it-works'

for (const [title, expected] of [
  ['修复迁移设计故障', ['principle-fix-root-causes', 'tdd']],
  ['API migration 重构', ['principle-migrate-callers-then-delete-legacy-apis', 'blast-radius']],
  ['重构并行任务', ['blast-radius', 'principle-test-behavior-not-implementation']],
  ['并行设计', ['swarm', sequence]],
  ['设计新入口', ['sharpen', sequence]],
  ['新增入口', ['tdd', 'principle-test-behavior-not-implementation']],
  ['../../outside', ['how']],
  ['调整颜色', []],
  ['文档', []],
]) test(`local pstack references: ${title}`, () => {
  const route = router.routeSkills(title)
  const refs = router.routePstack(title, route)
  assert.deepEqual(refs, expected.map(ref))
  const delivery = router.routePstack(title, route, 'delivery')
  assert.deepEqual(delivery, route.level === 'S' ? [] : [ref(prove)])
  for (const path of [...refs, ...delivery]) {
    const text = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
    assert.equal(text.split(/\r?\n/)[1], `name: ${path.split('/').at(-2)}`)
  }
})
