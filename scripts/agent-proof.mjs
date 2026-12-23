import { AssertionError } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const hash = value => createHash('sha256').update(value).digest('hex')
const dir = '.runtime/harness'
const limit = 65536
function requireProof(ok, message = 'Stale or invalid test proof') {
  if (!ok) throw new Error(message)
}

function taskHash({ title, base, branch, startedAt }) {
  const fields = [title, base, branch, startedAt]
  requireProof(fields.every(x => typeof x === 'string' && x.length || Number.isFinite(x)))
  return hash(JSON.stringify(fields))
}

function regular(file) {
  const parts = file.split('/')
  for (let i = 1; i < parts.length; i++) {
    requireProof(lstatSync(parts.slice(0, i).join('/')).isDirectory())
  }
  const stat = lstatSync(file)
  requireProof(stat.isFile())
  return stat
}

function fingerprint(file) {
  requireProof(typeof file === 'string' && /^(?:(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.test\.mjs|scripts\/test_\w+\.py)$/.test(file)
    && !file.startsWith('-') && !file.includes('./'), 'Unsafe test path')
  regular(file)
  return hash(readFileSync(file))
}

// Node loads this module as a reporter. Use runner events, never TAP-looking user output.
export default async function* reporter(events) {
  const results = []
  const parents = []
  for await (const { type, data } of events) {
    if (type === 'test:start') parents[data.nesting] = data.name
    if (type !== 'test:pass' && type !== 'test:fail') continue
    const { error, type: kind } = data.details
    if (data.skip || data.todo || error?.failureType === 'subtestsFailed') continue
    if (kind === 'suite' && !error) continue
    const id = [...parents.slice(0, data.nesting), data.name, data.line, data.column]
    const assertion = error?.failureType === 'testCodeFailure' && error.cause instanceof AssertionError
    results.push([id, type === 'test:pass' ? 'pass' : assertion ? 'fail' : 'error', error?.message?.slice(0, 512)])
  }
  yield '\n' + process.env.PROOF_MARKER + JSON.stringify(results) + '\n'
}

const unittest = `
import importlib.util, json, os, sys, unittest
rows = []
class Result(unittest.TestResult):
    def addSuccess(self, test):
        rows.append([test.id(), 'pass'])
    def addFailure(self, test, err):
        super().addFailure(test, err)
        rows.append([test.id(), 'fail' if issubclass(err[0], AssertionError) else 'error', str(err[1])[:512]])
sys.path.insert(0, os.path.abspath('scripts'))
spec = importlib.util.spec_from_file_location(sys.argv[1][:-3], 'scripts/' + sys.argv[1])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
exec(compile(open(spec.origin, 'rb').read(), spec.origin, 'exec'), module.__dict__)
suite = unittest.defaultTestLoader.loadTestsFromModule(module)
result = Result()
suite.run(result)
if result.errors or result.unexpectedSuccesses or len(result.failures) != sum(row[1]=='fail' for row in rows):
    sys.exit(2)
print('\\n' + os.environ['PROOF_MARKER'] + json.dumps(rows))
sys.exit(int(not result.wasSuccessful()))`

function execute(file, phase) {
  const env = { ...process.env, PROOF_MARKER: randomUUID() }
  delete env.NODE_TEST_CONTEXT
  const [bin, ...args] = file.endsWith('.py')
    ? ['python', '-B', '-c', unittest, file.slice(8)]
    : [process.execPath, '--test', process.allowedNodeEnvironmentFlags.has('--test-isolation')
        ? '--test-isolation=none' : '--experimental-test-isolation=none', `--test-reporter=${import.meta.url}`, file]
  const { status, error, stdout, stderr } = spawnSync(bin, args, {
    env, shell: false, timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8',
  })
  if (error) throw error
  const match = stdout.match(new RegExp(`\\n${env.PROOF_MARKER}([^\\r\\n]+)\\r?\\n$`))
  requireProof(match && status === (phase === 'red' ? 1 : 0), `Invalid ${phase} run: ${stderr.slice(-500)}`)
  return JSON.parse(match[1])
}

function targets(rows, phase, red) {
  const seen = new Set()
  const failed = []
  for (const [id, outcome] of rows) {
    const key = hash(JSON.stringify(id))
    requireProof(!seen.has(key) && ['pass', 'fail'].includes(outcome), 'Ambiguous or non-assertion test result')
    seen.add(key)
    if (outcome === 'fail') failed.push(key)
  }
  if (phase === 'red') requireProof(failed.length, 'RED requires an assertion failure')
  else requireProof(!failed.length && red.failed.every(id => seen.has(id)), 'Failing tests must pass in GREEN')
  return failed
}

function record(task, file, fileHash, phase, rows, id, red) {
  const failed = targets(rows, phase, red)
  const meta = { phase, file, fileHash, taskHash: taskHash(task), id, redHash: red?.logHash ?? null }
  const text = JSON.stringify({ ...meta, rows })
  requireProof(Buffer.byteLength(text) <= limit, 'Proof log too large')
  return { text, proof: { ...meta, failed, log: `${dir}/${id}.json`, logHash: hash(text) } }
}

function verify(task, proof, phase, red) {
  requireProof(/^[a-f0-9-]{36}$/.test(proof.id) && proof.log === `${dir}/${proof.id}.json`)
  requireProof(!red || proof.file === red.file)
  requireProof(regular(proof.log).size <= limit)
  const text = readFileSync(proof.log, 'utf8')
  const expected = record(task, proof.file, fingerprint(proof.file), phase, JSON.parse(text).rows, proof.id, red)
  requireProof(text === expected.text && isDeepStrictEqual(proof, expected.proof))
}

function capture(task, file, red) {
  const phase = red ? 'green' : 'red'
  taskHash(task)
  const before = fingerprint(file)
  const rows = execute(file, phase)
  requireProof(before === fingerprint(file), 'Test changed during run')
  if (red) verify(task, red, 'red')
  const { text, proof } = record(task, file, before, phase, rows, randomUUID(), red)
  for (const path of ['.runtime', dir]) {
    mkdirSync(path, { recursive: true })
    requireProof(lstatSync(path).isDirectory())
  }
  writeFileSync(proof.log, text, { flag: 'wx', mode: 0o600 })
  return proof
}

export function captureRed(task, file) {
  return capture(task, file)
}

export function captureGreen(task, red) {
  verify(task, red, 'red')
  return capture(task, red.file, red)
}

export function validatePair(task, red, green) {
  verify(task, red, 'red')
  verify(task, green, 'green', red)
  return true
}