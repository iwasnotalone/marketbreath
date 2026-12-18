import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  const ranked = rows.map(({ path, terms }) => {
    let score = changed.has(path) ? 1000 : names.has(stem(path)) ? 500 : 0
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
