import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { plan } from './agent-impact.mjs'

const dir = '.runtime/harness'
const checkpoint = `${dir}/checkpoint.json`
const lock = `${dir}/lock`
const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
const git = (...args) => execFileSync('git', args, {
  env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024,
})
const branch = () => git('symbolic-ref', '--short', 'HEAD').trim()
const head = () => git('rev-parse', 'HEAD').trim()

function save(state) {
  const tmp = `${checkpoint}.${randomUUID()}`
  try {
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' })
    renameSync(tmp, checkpoint)
  } finally { rmSync(tmp, { force: true }) }
}

function snapshot(task) {
  if (task.branch !== branch()) throw Error(`branch changed; return to ${task.branch}`)
  const current = head()
  if (task.base !== current) git('merge-base', '--is-ancestor', task.base, current)
  // Keep the three layers separate: staged edits can be undone in the worktree.
  const diff = (...args) => git('diff', '--name-only', '-z', '--no-renames', ...args, '--')
  const layers = [diff(task.base, current), diff('--cached', current), diff(),
    git('ls-files', '--others', '--exclude-standard', '-z', '--', '.', ':(exclude).runtime/harness/**')]
  const files = [...new Set(layers.flatMap(layer => layer.split('\0')).filter(Boolean))].sort()
  const impact = plan(task.title, files)
  if (impact.commands.some(c => c.join(' ') === 'git diff --check HEAD')) {
    impact.commands = [['git','diff','--check',task.base,current],
      ['git','diff','--check','--cached',current], ['git','diff','--check']]
  }
  const hash = createHash('sha256').update(JSON.stringify([current, layers, impact.commands]))
  hash.update(git('ls-files', '--stage', '-z'))
  for (const path of files) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    hash.update(JSON.stringify([path, stat?.mode, stat?.size]))
    if (!stat || stat.isDirectory()) continue
    if (stat.isSymbolicLink()) hash.update(readlinkSync(path))
    else if (stat.isFile()) hash.update(readFileSync(path))
    else throw Error(`unsupported file: ${path}`)
  }
  return { head: current, files, untracked: layers[3].split('\0').filter(Boolean), impact, fingerprint: hash.digest('hex') }
}

async function verify(command, index) {
  let [exe, ...args] = command
  if (exe === 'npm' && (env.npm_execpath || process.platform === 'win32')) {
    args.unshift(env.npm_execpath || join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'))
    exe = process.execPath
  }
  const started = performance.now()
  const child = spawn(exe, args, { env, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
  let tail = Buffer.alloc(0)
  const append = chunk => { tail = Buffer.concat([tail, chunk]).subarray(-65536) }
  child.stdout.on('data', append)
  child.stderr.on('data', append)
  child.on('error', error => append(Buffer.from(error.message)))
  const code = await new Promise(resolve => child.on('close', resolve))
  const durationMs = Math.round(performance.now() - started)
  const log = `${dir}/check-${index}.log`
  writeFileSync(log, tail)
  console.log(`${command.join(' ')}: ${code === 0 ? 'pass' : 'failed'} ${durationMs}ms ${log}`)
  if (code !== 0) console.error(tail.toString().slice(-600))
  return { command, code, durationMs, log }
}

async function main() {
  const [action, ...args] = process.argv.slice(2)
  let tokens
  if (args.at(-2) === '--tokens') {
    const value = args.pop()
    args.pop()
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error('invalid --tokens')
    tokens = Number(value)
  }
  if (args.includes('--tokens')) throw Error('invalid --tokens')
  const title = args.join(' ').trim()
  if (action === 'start' ? !title : args.length || !['resume', 'check', 'finish'].includes(action)) {
    throw Error('usage: start <title> | resume | check | finish [--tokens N]')
  }
  let task = existsSync(checkpoint) ? JSON.parse(readFileSync(checkpoint, 'utf8')) : null
  if (action === 'start') {
    if (task && task.status !== 'finished') throw Error('active task; use resume')
    task = { title, base: head(), branch: branch(), startedAt: Date.now(), status: 'active', tokens: null }
  } else if (!task || task.status === 'finished') throw Error('no active task; use start')
  const before = snapshot(task)
  const stale = task.fingerprint && task.fingerprint !== before.fingerprint
  console.log(`${task.title} | ${task.branch} ${before.head.slice(0, 10)} | ${task.status}${stale ? ' (stale)' : ''} | ${before.files.length} files | ${before.impact.level}`.slice(0, 400))
  if (action === 'resume' || action === 'start') {
    console.log(JSON.stringify(before.impact).slice(0, 1200))
    if (action === 'start') save({ ...task, ...before, tokens: tokens ?? null })
    return
  }
  const started = performance.now()
  Object.assign(task, before, { status: 'checking', results: [], tokens: tokens ?? task.tokens })
  save(task)
  try {
    if (!before.files.length || !before.impact.commands.length) throw Error('empty changes or verification plan')
    for (const file of before.untracked) {
      if (/\.mdx?$/i.test(file) && lstatSync(file).isFile() && /[ \t]+\r?$|^(?:<{7}|={7}|>{7})(?: |$)/m.test(readFileSync(file,'utf8'))) {
        throw Error(`untracked document whitespace or conflict: ${file}`)
      }
    }
    for (const command of before.impact.commands) {
      const result = await verify(command, task.results.length)
      task.results.push(result)
      if (result.code !== 0) throw Error(`verification failed: ${result.log}`)
    }
    if (snapshot(task).fingerprint !== before.fingerprint) throw Error('stale: changed during verification')
    task.status = action === 'finish' ? 'finished' : 'passed'
  } catch (error) {
    task.status = 'failed'
    throw error
  } finally {
    task.durationMs = Math.round(performance.now() - started)
    task.updatedAt = Date.now()
    task.elapsedMs = task.updatedAt - task.startedAt
    save(task)
  }
  console.log(`${task.status} ${task.durationMs}ms`)
}

try {
  if (git('rev-parse', '--show-prefix').trim()) throw Error('run from repository root')
  mkdirSync(dir, { recursive: true })
  try { mkdirSync(lock) } catch (error) {
    if (error.code === 'EEXIST') throw Error(`harness busy; check ${lock}`)
    throw error
  }
  try { await main() } finally { rmSync(lock, { recursive: true }) }
} catch (error) {
  console.error(error.message.slice(0, 600))
  process.exitCode = 1
}
