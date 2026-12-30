import { pstackWorkflow, routePstack, routeSkills } from './agent-skill-router.mjs'
import { captureRed, captureGreen, validatePair } from './agent-proof.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util'
import { planTask } from './agent-team.mjs'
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

function snapshot(task, capture = false) {
  if (task.branch !== branch()) throw Error(`branch changed; return to ${task.branch}`)
  const current = head()
  if (task.base !== current) git('merge-base', '--is-ancestor', task.base, current)
  // Keep the three layers separate: staged edits can be undone in the worktree.
  const diff = (...args) => git('diff', '--name-only', '-z', '--no-renames', ...args, '--')
  const layers = [diff(task.base, current), diff('--cached', current), diff(),
    git('ls-files', '--others', '--exclude-standard', '-z', '--', '.', ':(exclude).runtime/harness/**')]
  const sets = layers.map(layer => new Set(layer.split('\0').filter(Boolean)))
  const dirty = [...new Set(sets.flatMap(set => [...set]))].sort()
  const index = git('ls-files', '--stage', '-z')
  const entries = new Map()
  for (const entry of index.split('\0')) {
    const tab = entry.indexOf('\t')
    if (tab < 0) continue
    const path = entry.slice(tab + 1)
    entries.set(path, [...(entries.get(path) ?? []), entry.slice(0, tab)])
  }
  const states = new Map()
  for (const path of dirty) {
    const hash = createHash('sha256')
    hash.update(JSON.stringify([sets.map(set => set.has(path)), entries.get(path)]))
    const stat = lstatSync(path, { throwIfNoEntry: false })
    hash.update(JSON.stringify([path, stat?.mode, stat?.size]))
    if (stat?.isSymbolicLink()) hash.update(readlinkSync(path))
    else if (stat?.isFile()) hash.update(readFileSync(path))
    else if (stat && !stat.isDirectory()) throw Error(`unsupported file: ${path}`)
    states.set(path, hash.digest('hex'))
  }
  // Only a new start captures the baseline. Legacy checkpoints keep full scope.
  if (capture) task.baseline = Object.fromEntries(states)
  const baseline = task.baseline ?? {}
  const files = [...new Set([...dirty, ...Object.keys(baseline)])]
    .filter(path => !Object.hasOwn(baseline, path) || baseline[path] !== states.get(path)).sort()
  const untracked = files.filter(file => sets[3].has(file))
  const impact = plan(task.title, files)
  // Broad checks already run these tests through test:agents.
  if (!impact.commands.some(c => c[0] === 'npm' && ['test:agents','verify'].includes(c[2]))) {
    const guards = []
    if (files.some(f => /^(src|server)\/.*\.[cm]?[jt]sx?$/i.test(f))) guards.push('scripts/agent-boundaries.test.mjs')
    if (impact.modules.includes('daily-picks') && files.some(f => !/\.mdx?$/i.test(f))) guards.push('scripts/agent-invariants.test.mjs')
    if (guards.length) impact.commands.unshift(['node','--test',...guards])
  }
  if (impact.commands.some(c => c.join(' ') === 'git diff --check HEAD')) {
    impact.commands = [['git','diff','--check',task.base,current],
      ['git','diff','--check','--cached',current], ['git','diff','--check']]
    const scope = Object.keys(baseline).length && files.length
      ? ['--', ...files.map(path => `:(literal)${path}`)] : []
    for (const command of impact.commands) command.push(...scope)
  }
  if (!files.length) Object.assign(impact, { level: 'pending', commands: [] })
  // Include all observed layers, even if only a subset requires checks.
  const fingerprint = digest(JSON.stringify([current, layers, index, baseline, [...states], impact.commands]))
  return { head: current, files, untracked, impact, fingerprint }
}

async function enforceArchitecture({ files, head }) {
  const candidates = files.filter(file => /^(?:package\.json$|docs\/decisions\/[^/]+\.md$|server\/platform\/migrations\/[^/]+\.sql$|(?:src|server)\/.*\.[cm]?[jt]sx?$)/.test(file))
  if (!candidates.length) return
  const tracked = new Set(git('ls-tree', '-r', '--name-only', '-z', head, '--',
    'src', 'server', 'package.json', 'docs/decisions').split('\0'))
  const changes = []
  for (const file of candidates) {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue
    const after = readFileSync(file, 'utf8')
    // Only parent traversal can cross layers. Skip loading old blobs for unrelated edits.
    if (/\.[cm]?[jt]sx?$/.test(file) && !after.includes('../') &&
        !/(?:^|[/-])routes?[/.]/.test(file) &&
        (tracked.has(file) || !file.startsWith('server/') || /\.(test|spec)\./.test(file) || /tsx?$/.test(file))) continue
    const before = tracked.has(file) ? git('show', `${head}:${file}`) : null
    if (before?.replaceAll('\r\n', '\n') !== after.replaceAll('\r\n', '\n')) changes.push({ file, before, after })
  }
  if (!changes.length) return
  const { checkArchitecture } = await import('./agent-architecture.mjs')
  const { errors, warnings } = checkArchitecture(changes)
  for (const warning of warnings) console.warn(`architecture warning: ${warning}`)
  if (errors.length) throw Error(`architecture: ${errors.join('\n')}`)
}

const digest = tail => createHash('sha256').update(tail).digest('hex')

function executedTests(command, output) {
  const text = stripVTControlCharacters(output.toString()).replaceAll('\r', '\n')
  const last = regex => [...text.matchAll(regex)].at(-1)
  const [exe, first, second] = command
  if ((exe === 'node' && first === '--test') ||
      (exe === 'npm' && first === 'run' && second === 'test:agents')) {
    return Number(last(/^[#ℹ]? *pass +(\d+) *$/gm)?.[1] ?? 0)
  }
  if (exe === 'python' && first === '-m' && second === 'unittest') {
    const summary = last(/^Ran (\d+) tests? in [^\n]+\n+OK(?: \(([^)]*)\))?$/gm)
    return summary ? Number(summary[1]) - Number(summary[2]?.match(/skipped=(\d+)/)?.[1] ?? 0) : 0
  }
  if (exe === 'node' && first.includes('playwright') && second === 'test') {
    return Number(last(/^ *(\d+) passed\b/gm)?.[1] ?? 0)
  }
  return null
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
  rmSync(log, { force: true })
  writeFileSync(log, tail, { flag: 'wx' })
  const executed = executedTests(command, tail)
  const passed = code === 0 && (executed === null || executed > 0)
  console.log(`${command.join(' ')}: ${passed ? 'pass' : 'failed'} ${durationMs}ms ${log}`)
  if (code !== 0) console.error(tail.toString().slice(-600))
  return { command, code, durationMs, log, executed, digest: digest(tail) }
}

function checkPstack(title, route) {
  const work = routePstack(title, route)
  const delivery = routePstack(title, route, 'delivery')
  const plan = pstackWorkflow(title, route)
  delivery.push(...plan.delivery)
  for (const path of new Set([...work, ...plan.work, ...delivery])) {
    const file = new URL(`../${path}`, import.meta.url)
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw Error(`missing pstack reference: ${path}`)
    if (!path.endsWith('/SKILL.ref.md')) {
      if (!readFileSync(file, 'utf8').trim()) throw Error(`empty pstack reference: ${path}`)
      continue
    }
    const header = /^---\r?\n([\s\S]*?)\r?\n---\r?$/m.exec(readFileSync(file, 'utf8'))
    const names = header?.[1].split(/\r?\n/).filter(line => line.startsWith('name:'))
    if (header?.index !== 0 || names.length !== 1 || names[0] !== `name: ${path.split('/').at(-2)}`) {
      throw Error(`invalid pstack name: ${path}`)
    }
  }
  if (delivery.length) console.log(`pstack delivery: ${delivery.join(', ')}`)
}

function audit() {
  if (process.argv.length !== 3) throw Error('usage: audit')
  if (existsSync(lock)) throw Error('harness busy')
  if (!existsSync(checkpoint)) throw Error('missing checkpoint')
  const raw = readFileSync(checkpoint, 'utf8')
  let task
  try { task = JSON.parse(raw) } catch { throw Error('invalid checkpoint') }
  if (task?.status !== 'finished') throw Error('finished checkpoint required')
  if (!task.title?.trim() || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(task.base)) throw Error('invalid checkpoint')
  if (task.head !== head()) throw Error('stale HEAD')
  const current = snapshot(task)
  checkPstack(task.title, routeSkills(task.title, current.files, current.impact))
  validateEvidence(task, current)
  if (existsSync(lock) || readFileSync(checkpoint, 'utf8') !== raw) throw Error('checkpoint changed during audit')
  console.log(`audit passed: ${current.impact.commands.length} checks`)
}

function validateEvidence(task, current) {
  requireProof(task, current)
  const commands = current.impact.commands
  if (!current.files.length || current.fingerprint !== task.fingerprint ||
      !isDeepStrictEqual(current.files, task.files) || !isDeepStrictEqual(current.untracked, task.untracked) ||
      !isDeepStrictEqual(current.impact, task.impact)) throw Error('stale checkpoint or plan')
  if (!commands.length || !Array.isArray(task.results) || commands.length !== task.results.length) {
    throw Error('incomplete evidence')
  }
  commands.forEach((command, i) => {
    const result = task.results[i]
    const log = `${dir}/check-${i}.log`
    const stat = lstatSync(log, { throwIfNoEntry: false })
    if (result?.code !== 0 || !isDeepStrictEqual(result.command, command) ||
        !Number.isSafeInteger(result.durationMs) || result.durationMs < 0 ||
        result.log !== log || !stat?.isFile() || stat.size > 65536) throw Error(`invalid evidence: ${log}`)
    const tail = readFileSync(log)
    const executed = executedTests(command, tail)
    if (result.digest !== digest(tail) || result.executed !== executed || (executed !== null && executed <= 0)) {
      throw Error(`invalid evidence: ${log}`)
    }
  })
}

const ttlMs = 15 * 60 * 1000

function offline({ level, modules, commands }) {
  if (!['S', 'M'].includes(level) || modules?.some(m => ['auth-billing', 'shared'].includes(m))) return false
  if (Object.entries(env).some(([key, value]) => /(?:^|_)LIVE(?:_|$)/i.test(key) && value && !/^(0|false|no|off)$/i.test(value))) return false
  return commands.every(([exe, first, ...rest]) => {
    if (/playwright|browser|live|e2e/i.test([exe, first, ...rest].join(' '))) return false
    return (exe === 'git' && first === 'diff' && rest[0] === '--check') ||
      (exe === 'node' && first === '--test') ||
      (exe === 'python' && first === '-m' && rest[0] === 'unittest') ||
      (exe === 'npm' && first === 'run' && rest.length === 1 && rest[0] === 'test:agents')
  })
}

// Never persist environment values. Unreadable optional inputs disable reuse only.
function runtimeHash() {
  try {
    const configs = readdirSync('.').filter(f => /^\.env(?:\.|$)/i.test(f)).sort()
    const inputs = [...configs, 'package.json', 'package-lock.json', 'node_modules/.package-lock.json']
    return digest(JSON.stringify([process.cwd(), process.execPath, process.execArgv, process.versions,
      process.platform, process.arch, Object.keys(env).sort().map(k => [k, env[k]]),
      inputs.map(f => [f, existsSync(f) ? digest(readFileSync(f)) : null])]))
  } catch { return null }
}

function evidenceKey(task, runtime) {
  return digest(JSON.stringify([task.title, task.base, task.branch, task.startedAt, task.head,
    task.fingerprint, task.results, task.checkedAt, runtime]))
}

function reusable(task, current) {
  const age = Date.now() - task.checkedAt
  if (task.status !== 'passed' || task.head !== current.head || !offline(current.impact) ||
      !Number.isSafeInteger(task.checkedAt) || age < 0 || age > ttlMs) return false
  const runtime = runtimeHash()
  if (!runtime || task.evidenceKey !== evidenceKey(task, runtime)) return false
  try { validateEvidence(task, current) } catch { return false }
  return true
}

function requireProof(task, current, execute = false) {
  const route = routeSkills(task.title, current.files, current.impact)
  if (route.debug && ![task.diagnosis?.reproduction, task.diagnosis?.cause].every(v => typeof v === 'string' && v.trim().length >= 4)) {
    throw Error('diagnose "reproduction" "root cause" required')
  }
  if (!route.critical && !task.red) return
  if (!task.red || !current.files.includes(task.redFile)) throw Error('red <changed test file> required before implementation')
  if (execute) task.green = captureGreen(task, task.red)
  validatePair(task, task.red, task.green)
}

async function runtimeProbe(port = '3001') {
  if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port)>65535) throw Error('invalid local port')
  const base = `http://127.0.0.1:${port}`
  const get = async path => {
    const res = await fetch(base + path, {redirect:'error',signal:AbortSignal.timeout(6000)})
    if (!res.ok) throw Error(`runtime ${path}: HTTP ${res.status}`)
    return res
  }
  const ready = await (await get('/api/ready')).json()
  if (ready.status !== 'ready') throw Error('service not ready')
  const html = await (await get('/')).text()
  const asset = html.match(/src="(\/assets\/[a-zA-Z0-9_.-]+\.js)"/)?.[1]
  if (!asset || !readFileSync('dist/index.html','utf8').includes(`src="${asset}"`)) throw Error('served entry differs from local dist')
  const hash = digest(Buffer.from(await (await get(asset)).arrayBuffer()))
  if (hash !== digest(readFileSync('dist'+asset))) throw Error('served JS differs from local dist')
  return {base,asset,hash,at:Date.now(),scope:'ready + local dist entry only; business unverified'}
}

async function main() {
  let [action = 'resume', ...args] = process.argv.slice(2)
  if (action === 'runtime') {
    if (args.length > 1) throw Error('runtime [port]')
    const task = JSON.parse(readFileSync(checkpoint, 'utf8'))
    if (task.status !== 'finished') throw Error('finish first')
    validateEvidence(task, snapshot(task))
    const probe = await runtimeProbe(args[0])
    validateEvidence(task, snapshot(task))
    save({...task, probe, delivery:'runtime-probed'})
    console.log(JSON.stringify(probe)); return
  }
  if (action === 'quick') {
    if (existsSync(checkpoint) && JSON.parse(readFileSync(checkpoint,'utf8')).status !== 'finished') throw Error('active task; use resume')
    const {quick} = await import('./agent-quick.mjs')
    return quick(args.join(' ').trim(),git)
  }
  const fresh = action === 'finish' && args.includes('--fresh')
  if (fresh) args.splice(args.indexOf('--fresh'), 1)
  let tokens
  if (args.at(-2) === '--tokens') {
    const value = args.pop()
    args.pop()
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error('invalid --tokens')
    tokens = Number(value)
  }
  if (args.includes('--tokens')) throw Error('invalid --tokens')
  const replace = action === 'start' && args.includes('--replace')
  if (replace) args.splice(args.indexOf('--replace'), 1)
  const title = args.join(' ').trim()
  if (action === 'start' ? !title : action === 'diagnose' ? args.length !== 2 : action === 'red' ? args.length !== 1 : args.length || !['resume', 'check', 'finish'].includes(action)) {
    throw Error('usage: start [--replace] <title> | resume | check | finish [--fresh] [--tokens N] | audit | diagnose <repro> <cause> | red <test> | runtime [port]')
  }
  let task = existsSync(checkpoint) ? JSON.parse(readFileSync(checkpoint, 'utf8')) : null
  if (replace && task?.status !== 'failed') throw Error('--replace requires a failed task')
  if (action === 'start' && !replace && task?.title === title && task.status !== 'finished') action = 'resume'
  if (action === 'start') {
    if (!replace && task && task.status !== 'finished') throw Error('active task; use resume')
    task = { title, base: head(), branch: branch(), startedAt: Date.now(), status: 'active', tokens: null }
  } else if (!task || task.status === 'finished') throw Error('no active task; use start')
  const before = snapshot(task, action === 'start')
  const route = routeSkills(task.title, before.files, before.impact)
  task.route = route
  if (action === 'diagnose') {
    if (!args.every(v => v.trim().length >= 4 && v.length <= 400)) throw Error('diagnose: provide reproduction and cause (4–400 chars)')
    save({...task,diagnosis:{reproduction:args[0],cause:args[1]},status:'active'})
    console.log('diagnosis recorded'); return
  }
  if (action === 'red') {
    const file = args[0].replaceAll('\\','/')
    if (!before.files.includes(file)) throw Error('red requires a changed test')
    if (before.files.some(path => routeSkills('',[path],{}).critical)) throw Error('red must precede critical production changes')
    const red = captureRed(task,file)
    save({...task,red,redFile:file,green:null,status:'active'})
    console.log('red captured'); return
  }
  const stale = task.fingerprint && task.fingerprint !== before.fingerprint
  console.log(`${task.title} | ${task.branch} ${before.head.slice(0, 10)} | ${task.status}${stale ? ' (stale)' : ''} | ${before.files.length} files | ${before.impact.level}`.slice(0, 400))
  if (action === 'resume' || action === 'start') {
    console.log(`skills ${before.files.length ? route.level : 'pending'}/${route.kind}: ${route.skills.join(', ')} | ${route.debug?'diagnose ':''}${route.critical?'red required ':''}see .agents/protocols/superpowers.md`)
    const plan = pstackWorkflow(task.title, route)
    const refs = [...new Set([...routePstack(task.title, route), ...plan.work])]
    if (plan.delivery.length) console.log('before finish: ' + plan.delivery.join(', '))
    if (refs.length) console.log(`pstack: ${refs.join(', ')}`)
    const { moduleContext } = await import('./agent-index.mjs')
    const { files, impact } = before
    console.log('team ' + JSON.stringify(planTask({ title: task.title, files, impact, route })))
    const context = [...new Set([...(impact.context ?? []), ...moduleContext(task.title, files)])]
    console.log(JSON.stringify({ ...impact, context }).slice(0, 1800))
    if (task.status === 'failed') console.log(`error: ${String(task.error ?? 'verification failed').slice(0, 240)}`)
    const next = !before.files.length ? 'edit files' : task.status === 'failed' && !stale ? 'fix failure, then check' : 'finish'
    console.log(`next: ${next}`)
    if (replace) {
      const archive = `${dir}/failed-${randomUUID()}.json`
      writeFileSync(archive, readFileSync(checkpoint), { flag: 'wx' })
      console.log(`archived: ${archive}`)
    }
    if (action === 'start') save({ ...task, ...before, tokens: tokens ?? null })
    return
  }
  const started = performance.now()
  await enforceArchitecture(before)
  checkPstack(task.title, route)
  if (action === 'finish' && !fresh && reusable(task, before)) {
    const updatedAt = Date.now()
    save({ ...task, status: 'finished', delivery:'checks-passed', tokens: tokens ?? task.tokens, reused: true,
      updatedAt, elapsedMs: updatedAt - task.startedAt })
    console.log(`finished: reused ${task.results.length} checks`)
    return
  }
  const runtime = action === 'check' && offline(before.impact) ? runtimeHash() : null
  delete task.error
  delete task.evidenceKey
  delete task.checkedAt
  Object.assign(task, before, { status: 'checking', results: [], tokens: tokens ?? task.tokens })
  save(task)
  try {
    if (!before.files.length || !before.impact.commands.length) throw Error('empty changes or verification plan')
    requireProof(task,before,true)
    for (const file of before.untracked) {
      if (/\.mdx?$/i.test(file) && lstatSync(file).isFile() && /[ \t]+\r?$|^(?:<{7}|={7}|>{7})(?: |$)/m.test(readFileSync(file,'utf8'))) {
        throw Error(`untracked document whitespace or conflict: ${file}`)
      }
    }
    for (const command of before.impact.commands) {
      const result = await verify(command, task.results.length)
      task.results.push(result)
      if (result.code === 0 && result.executed !== null && result.executed <= 0) throw Error(`no executed tests: ${result.log}`)
      if (result.code !== 0) throw Error(`verification failed: ${result.log}`)
    }
    if (snapshot(task).fingerprint !== before.fingerprint) throw Error('stale: changed during verification')
    task.delivery = 'checks-passed'
    task.status = action === 'finish' ? 'finished' : 'passed'
  } catch (error) {
    task.status = 'failed'
    task.error = error.message.slice(0, 240)
    throw error
  } finally {
    task.durationMs = Math.round(performance.now() - started)
    task.updatedAt = Date.now()
    if (task.status === 'passed' && runtime && runtime === runtimeHash()) {
      task.checkedAt = task.updatedAt
      task.evidenceKey = evidenceKey(task, runtime)
    }
    task.elapsedMs = task.updatedAt - task.startedAt
    save(task)
  }
  console.log(`${task.status} ${task.durationMs}ms`)
}

try {
  if (git('rev-parse', '--show-prefix').trim()) throw Error('run from repository root')
  if (process.argv[2] === 'audit') audit()
  else {
    mkdirSync(dir, { recursive: true })
    try { mkdirSync(lock) } catch (error) {
      if (error.code === 'EEXIST') throw Error(`harness busy; check ${lock}`)
      throw error
    }
    try { await main() } finally { rmSync(lock, { recursive: true }) }
  }
} catch (error) {
  console.error(error.message.slice(0, 600))
  process.exitCode = 1
}
