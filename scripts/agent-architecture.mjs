import { posix as path } from 'node:path'

function edges(file, source) {
  const other = file.startsWith('src/') ? 'server' : 'src'
  const targets = new Set()
  // Consume comments and unrelated literals before matching module specifiers.
  const modules = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|\b(?:from|import|(?:import|require)\s*\()\s*(['"`])(\.\.?\/[^'"`\r\n]+)\1|(['"`])(?:\\[\s\S]|(?!\3)[^\\])*\3/g
  const clean = source.replace(/(['"`])(?:\\[\s\S]|(?!\1)[^\\])*\1|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    token => token.startsWith('/') ? ' ' : token)
  for (const [, , specifier] of clean.matchAll(modules)) {
    if (!specifier) continue
    const target = path.join(path.dirname(file), specifier.split(/[?#]/)[0])
    if (target.split('/')[0].toLowerCase() === other) targets.add(target)
  }
  return targets
}

export function checkArchitecture(changes) {
  const errors = [], warnings = []
  const risks = []
  const fields = ['选择：', '替代：', '影响：', '回退：']
  const documented = changes.some(({ file, before, after }) => {
    if (!/^docs\/decisions\/[^/]+\.md$/.test(file) || before === after) return false
    const lines = after.split(/\r?\n/).map(line => line.trim())
    return fields.every(field => lines.some(line => line.startsWith(field) && line.length > field.length))
  })
  for (const { file, before, after } of changes) {
    if (file === 'package.json') {
      const runtime = pkg => ({ ...pkg.dependencies, ...pkg.optionalDependencies })
      const previous = runtime(JSON.parse(before ?? '{}'))
      for (const name of Object.keys(runtime(JSON.parse(after)))) {
        if (!Object.hasOwn(previous, name)) risks.push(`package.json: ${name}`)
      }
    }
    if (before === null && /^server\/platform\/migrations\/[^/]+\.sql$/.test(file)) risks.push(file)
    if (!/^(src|server)\/.*\.[cm]?[jt]sx?$/.test(file)) continue
    if (file.startsWith('server/')) {
      if (before === null && !/\.(test|spec)\./.test(file) && /\.[cm]?jsx?$/.test(file)) {
        warnings.push(`${file}: 新后端模块优先使用 TypeScript`)
      }
      if (/(?:^|[/-])routes?[/.]/.test(file)) {
        const previous = new Set((before ?? '').split(/\r?\n/).map(line => line.trim()))
        const sql = /\b(?:select\s+|insert\s+into|update\s+\w+\s+set|delete\s+from|create\s+table|alter\s+table)/i
        if (after.split(/\r?\n/).some(line => !previous.has(line.trim()) && sql.test(line))) {
          warnings.push(`${file}: 路由新增 SQL，请移至数据访问层`)
        }
      }
    }
    const existing = edges(file, before ?? '')
    for (const target of edges(file, after)) {
      if (!existing.has(target)) errors.push(`${file}: 禁止新增跨层引用 → ${target}`)
    }
  }
  if (risks.length && !documented) {
    errors.push(`请更新 docs/decisions/*.md，分行填写 ${fields.join('、')} (${risks.join(', ')})`)
  }
  return { errors, warnings }
}
