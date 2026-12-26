import { isBuiltin } from 'node:module'
import { posix as path } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript/unstable/ast'
import { createVirtualFileSystem } from 'typescript/unstable/fs'
import { API } from 'typescript/unstable/sync'

const root = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/')

function forbiddenTarget(file, specifier) {
  // Existing Node contract test exercises the browser's return calculations directly.
  if (file === 'server/modules/strategy/tests/ai-performance.test.mjs' && specifier === '../../../../src/ai-performance.ts') return
  if (file.startsWith('src/') && isBuiltin(specifier)) return 'Node builtin'
  const other = file.startsWith('src/') ? 'server' : 'src'
  const normalized = specifier.replaceAll('\\', '/').split(/[?#]/, 1)[0]
  if (!normalized.startsWith('.') && !normalized.startsWith('/')) return
  const target = path.resolve('/', path.dirname(file), normalized).toLowerCase().split('/')[1]
  if (target === other) return other
}

function moduleLiteral(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier
  if (ts.isExternalModuleReference(node)) return node.expression
  if (ts.isImportTypeNode(node)) return node.argument.literal
  if (ts.isCallExpression(node)) {
    const callee = node.expression
    if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) {
      return node.arguments[0]
    }
  }
}

function inspect(file, source, violations) {
  function visit(node) {
    const literal = moduleLiteral(node)
    if (literal && ts.isStringLiteralLikeNode(literal)) {
      const target = forbiddenTarget(file, literal.text)
      if (target) {
        const { line } = source.getLineAndCharacterOfPosition(literal.pos)
        violations.push(`${file}:${line + 1}: ${file.split('/')[0]} cannot import ${target} (${literal.text})`)
      }
    }
    node.forEachChild(visit)
  }
  visit(source)
}

export function checkBoundaries(files) {
  // TypeScript 7 exposes parsed trees through a project. Keep it in memory,
  // with explicit inputs so the app tsconfig cannot exclude server or test files.
  const config = root + 'tsconfig.boundaries.json'
  const inputs = Object.fromEntries(Object.entries(files).map(([file, text]) => [root + file, text]))
  inputs[config] = JSON.stringify({
    compilerOptions: { allowJs: true, noResolve: true, noLib: true, types: [] },
    files: Object.keys(files),
  })
  const api = new API({ fs: createVirtualFileSystem(inputs) })
  try {
    const snapshot = api.updateSnapshot({ openProjects: [config] })
    const { program } = snapshot.getProjects()[0]
    const violations = []
    for (const file of Object.keys(files)) {
      const source = program.getSourceFile(root + file)
      if (!source) throw new Error(`TypeScript did not load ${file}`)
      inspect(file, source, violations)
    }
    return violations
  } finally {
    api.close()
  }
}
