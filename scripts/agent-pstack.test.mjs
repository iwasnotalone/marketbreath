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

function workflow(title, files) {
  return router.pstackWorkflow(title, router.routeSkills(title, files))
}

test('workflow combines specialist checks with debugging and delivery', () => {
  const plan = workflow('修复计费队列性能回退，比较方案')
  for (const name of ['arena', 'statechart', 'benchmark-checklist', 'tdd']) {
    assert.ok(plan.work.includes(ref(name)), name)
  }
  assert.ok(plan.work.some(path => path.endsWith('/bug-fix.md')))
  assert.ok(plan.work.includes('.agents/protocols/business-checks.md'))
  assert.deepEqual(plan.delivery, ['unslop', 'interrogate'].map(ref))
  for (const path of [...plan.work, ...plan.delivery]) {
    assert.ok(readFileSync(new URL('../' + path, import.meta.url), 'utf8').trim())
  }
})

test('workflow keeps quick light and selects playbooks from fixed paths', () => {
  assert.deepEqual(workflow('文档'), { work: [], delivery: [] })
  for (const [title, leaf] of [['新增入口','feature'],['重构','refactoring'],['benchmark','perf-issue'],['../../outside','investigation']]) {
    const {work} = workflow(title)
    assert.ok(work.includes('.agents/pstack/skills/poteto-mode/playbooks/' + leaf + '.md'))
    assert.ok(work.every(path => !path.includes('..')))
    for (const path of work) readFileSync(new URL('../' + path, import.meta.url))
  }
})
