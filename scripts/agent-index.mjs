import { execFileSync } from 'node:child_process'
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { posix } from 'node:path'

const dir = '.runtime/harness'
const cache = `${dir}/module-index.json`
const aliases = [
  [/广度|看板|盘中|采集/, 'breadth dashboard intraday collect'],
  [/选股|尾盘|每日推荐/, 'daily picks'],
  [/协作|协调器|工作树|任务队列|门禁|多\s*agent/i, 'agent harness coordinator'],
  [/登录|注册|鉴权|认证|权限|账户|账号/, 'auth login account'],
  [/计费|支付|充值|额度|积分/, 'billing credits payment'],
  [/智能体|模型|对话|人工智能/, 'ai research chat agent'],
  [/策略/, 'strategy'], [/回测/, 'backtest'], [/量化|实验室/, 'lab quant'],
  [/知识库/, 'knowledge'], [/股票|个股/, 'stock'], [/后台/, 'admin']
]
const generic = new Set('src server scripts pages components tests test spec e2e index'.split(' '))
function words(value) {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)
    .filter(word => word.length > 1 && !generic.has(word))
}
function eligible(path) {
  return path.length <= 240 && /\.(?:[cm]?[jt]sx?|py|css|sql)$/i.test(path) &&
    !/(?:^|\/)(?:\.|(?:node_modules|dist|build|coverage|artifacts|data)\/)|[\x00-\x1f\\]|secret|credential|password|private[-_]?key|api[-_]?key|(?:^|[./_-])(?:env|tokens?|keys?)[./_-]/i.test(path)
}
const stem = path => posix.parse(path).name.replace(/^test_|\.(test|spec)$/i, '').toLowerCase()

// Import-scan budget: only ever read the head of a changed source file, never its full body.
const MAX_READ = 64 * 1024
const JS_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.mjs', '.cjs', '.js', '.jsx']
const isJsTs = path => /\.[cm]?[jt]sx?$/i.test(path)
const isPy = path => /\.py$/i.test(path)

// Bounded read of a changed file: regular files only, symlinks and traversal never followed.
function readHead(path) {
  let stat
  try { stat = lstatSync(path, { throwIfNoEntry: false }) } catch { return '' }
  if (!stat || !stat.isFile() || stat.isSymbolicLink()) return ''
  let fd
  try {
    fd = openSync(path, 'r')
    const buf = Buffer.alloc(Math.min(stat.size, MAX_READ))
    if (buf.length) readSync(fd, buf, 0, buf.length, 0)
    return buf.toString('utf8')
  } catch { return '' }
  finally {
    if (fd !== undefined) { try { closeSync(fd) } catch { /* already closed */ } }
  }
}

// Static local JS/TS import specifiers: import/export ... from, side-effect import, require(...).
function jsSpecifiers(src) {
  const out = new Set()
  let m
  const from = /\bfrom\s*(['"])([^'"\\]+)\1/g
  while ((m = from.exec(src))) out.add(m[2])
  const side = /\bimport\s*(['"])([^'"\\]+)\1/g
  while ((m = side.exec(src))) out.add(m[2])
  const req = /\brequire\s*\(\s*(['"])([^'"\\]+)\1\s*\)/g
  while ((m = req.exec(src))) out.add(m[2])
  return out
}

// Resolve a relative JS/TS import to an existing repo file (exact, then extension/index probing).
function resolveJs(dirPath, spec, pathSet) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null
  const norm = posix.normalize(posix.join(dirPath, spec))
  if (norm === '..' || norm.startsWith('../')) return null
  if (posix.extname(norm)) return pathSet.has(norm) ? norm : null
  for (const ext of JS_EXTS) if (pathSet.has(norm + ext)) return norm + ext
  for (const ext of JS_EXTS) {
    const idx = posix.join(norm, 'index' + ext)
    if (pathSet.has(idx)) return idx
  }
  return null
}

function goUp(dirPath, levels) {
  let base = dirPath
  for (let i = 0; i < levels; i++) {
    if (base === '') return null
    const parent = posix.dirname(base)
    base = parent === '.' ? '' : parent
  }
  return base
}

// Resolve a Python import to a sibling/package file: level 0 = plain `import x`, N = N dots in `from ...x import`.
function resolvePySibling(dirPath, level, name, pathSet) {
  const base = level <= 1 ? dirPath : goUp(dirPath, level - 1)
  if (base === null) return null
  for (const cand of [posix.join(base, `${name}.py`), posix.join(base, name, '__init__.py')]) {
    const norm = posix.normalize(cand)
    if (norm === '..' || norm.startsWith('../')) continue
    if (pathSet.has(norm)) return norm
  }
  return null
}

// Extract { level, name } sibling imports: from .x / from ..x / from x / from . import x / import x(.y).
function pyImports(src) {
  const out = []
  let m
  const from = /\bfrom\s+(\.+[A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*)\s+import\b/g
  while ((m = from.exec(src))) {
    const x = m[1]
    const dots = x.match(/^\.+/)?.[0] ?? ''
    const name = x.slice(dots.length)
    if (name) out.push({ level: dots.length, name })
  }
  const fromDots = /\bfrom\s+(\.+)\s+import\s+([A-Za-z_][A-Za-z0-9_]*)/g
  while ((m = fromDots.exec(src))) out.push({ level: m[1].length, name: m[2] })
  const masked = src.replace(/\bfrom\s+[\w.]+\s+import\b/g, ' ')
  const imp = /\bimport\s+([A-Za-z_][A-Za-z0-9_]*)/g
  while ((m = imp.exec(masked))) out.push({ level: 0, name: m[1] })
  return out
}

function inventory() {
  // Git still lists unstaged deletions. Validate existence on every query, even on cache hits.
  const raw = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024
  })
  const paths = [...new Set(raw.split('\0').filter(eligible))].sort().filter(path =>
    lstatSync(path, { throwIfNoEntry: false })?.isFile())
  const safeDir = ['.runtime', dir].every(path => {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    return !stat || stat.isDirectory()
  })
  const stat = safeDir && lstatSync(cache, { throwIfNoEntry: false })
  const writable = safeDir && (!stat || (stat.isFile() && stat.nlink === 1))
  if (writable && stat) {
    try {
      const rows = JSON.parse(readFileSync(cache, 'utf8'))
      if (Array.isArray(rows) && rows.length === paths.length && paths.every((path, i) =>
        rows[i].path === path && Array.isArray(rows[i].terms))) return rows
    } catch { /* Missing or incomplete cache: rebuild from live paths. */ }
  }
  const rows = paths.map(path => ({ path, terms: [...new Set(words(path.slice(0, path.lastIndexOf('.'))))] }))
  if (writable) {
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(cache, JSON.stringify(rows))
    } catch { /* Read-only worktrees still support context lookup. */ }
  }
  return rows
}

export function moduleContext(title = '', files = []) {
  let rows
  try { rows = inventory() } catch { return [] }
  const changed = new Set(files.map(path => path.replaceAll('\\', '/').replace(/^\.\//, '')).filter(eligible))
  const names = new Set([...changed].map(stem))
  const related = new Set([...changed].flatMap(path => words(path.slice(0, path.lastIndexOf('.')))))
  const hints = new Set(words(title))
  for (const [pattern, terms] of aliases) {
    if (pattern.test(title)) for (const term of terms.split(' ')) hints.add(term)
  }
  const pathSet = new Set(rows.map(row => row.path))
  // Direct dependencies: local static imports of changed files, ranked above weak keyword hits.
  const deps = new Set()
  for (const path of changed) {
    if (!pathSet.has(path)) continue
    let parent = posix.dirname(path)
    while (parent !== '.' && lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) parent = posix.dirname(parent)
    if (parent !== '.') continue
    const base = posix.dirname(path)
    const dirPath = base === '.' ? '' : base
    if (isPy(path)) {
      const src = readHead(path)
      if (!src) continue
      for (const { level, name } of pyImports(src)) {
        const hit = resolvePySibling(dirPath, level, name, pathSet)
        if (hit) deps.add(hit)
      }
    } else if (isJsTs(path)) {
      const src = readHead(path)
      if (!src) continue
      for (const spec of jsSpecifiers(src)) {
        const hit = resolveJs(dirPath, spec, pathSet)
        if (hit) deps.add(hit)
      }
    }
  }
  const ranked = rows.map(({ path, terms }) => {
    let score = changed.has(path) ? 1000 : names.has(stem(path)) ? 500 : deps.has(path) ? 400 : 0
    for (const term of terms) score += (related.has(term) ? 4 : 0) + (hints.has(term) ? 2 : 0)
    return { path, score }
  }).filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length)
  const result = []
  for (const { path } of ranked) {
    if (JSON.stringify([...result, path]).length <= 600) result.push(path)
    if (result.length === 8) break
  }
  return result
}
