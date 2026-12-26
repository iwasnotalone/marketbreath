import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { checkBoundaries } from './agent-boundaries.mjs'

test('resolve cross-layer imports from the importing directory', () => {
  assert.deepEqual(checkBoundaries({
    'src/pages/a.tsx': `import type { A } from '../../server/a'
      export * from '../../server/api.mjs'`,
    'server/routes/a.mjs': `export { b } from '../../src/b'`,
  }), [
    'src/pages/a.tsx:1: src cannot import server (../../server/a)',
    'src/pages/a.tsx:2: src cannot import server (../../server/api.mjs)',
    'server/routes/a.mjs:1: server cannot import src (../../src/b)',
  ])
})

test('catch literal calls and Node builtins, including subpaths', () => {
  assert.deepEqual(checkBoundaries({
    'src/view.ts': `import 'node:path'
      function load() { return require('fs/promises') }
      const lazy = () => import('../server/api')`,
    'server/a.cjs': 'require("../src/view"); import(`../src/app`)',
  }), [
    'src/view.ts:1: src cannot import Node builtin (node:path)',
    'src/view.ts:2: src cannot import Node builtin (fs/promises)',
    'src/view.ts:3: src cannot import server (../server/api)',
    'server/a.cjs:1: server cannot import src (../src/view)',
    'server/a.cjs:1: server cannot import src (../src/app)',
  ])
})

test('allow same-layer code, shared modules, packages and non-import text', () => {
  assert.deepEqual(checkBoundaries({
    'src/pages/view.tsx': `import '../server/client'
      export * from '../../server-utils'
      import 'react-dom/server'
      // require('fs')
      const example = "import('node:path')"
      loader.require('fs'); import(name)`,
    'server/a.mjs': `import 'node:fs'; require('path'); import('../shared/api')`,
  }), [])
})

test('the performance contract test has one exact cross-layer edge, not a directory exemption', () => {
  const violations = checkBoundaries({
    'server/modules/strategy/tests/ai-performance.test.mjs': `import '../../../../src/ai-performance.ts'; import '../../../../src/main'`,
    'server/modules/strategy/tests/ai-performance.mjs': `import '../../../../src/ai-performance.ts'`,
  })
  assert.equal(violations.length, 2)
  assert.match(violations[0], /main/)
  assert.match(violations[1], /ai-performance\.mjs/)
})

test('mixed-case Windows layer names and separators cannot bypass the rule', () => {
  const errors = checkBoundaries({
    'src/a.ts': `import '../Server/index.mjs'`,
    'server/a.mjs': String.raw`require('..\\SRC\\main.tsx')`,
  })
  assert.equal(errors.length, 2)
})

test('check every JS and TS file under src and server', () => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const files = {}
  for (const layer of ['src', 'server']) {
    const names = readdirSync(root + layer, { recursive: true })
      .filter(name => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(name)).sort()
    assert.ok(names.length, `No source files found under ${layer}`)
    for (const name of names) {
      const file = `${layer}/${name.replaceAll('\\', '/')}`
      files[file] = readFileSync(root + file, 'utf8')
    }
  }
  assert.deepEqual(checkBoundaries(files), [])
})

test('check TypeScript require assignments and import types', () => {
  assert.deepEqual(checkBoundaries({
    'src/a.cts': `import fs = require('fs')
      type A = import('../server/types').A`,
  }), [
    'src/a.cts:1: src cannot import Node builtin (fs)',
    'src/a.cts:2: src cannot import server (../server/types)',
  ])
})
