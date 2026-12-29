// rows.mjs: run named corpus rows and probe files on Node, --backend c and --backend llvm (and both again under --sanitize), comparing
// stdout, stderr and the exit code by bytes, with the corpus harness's rules (tests/harness/differential-suite.ts). cwd = the tree under test.
//   node rows.mjs [--rows "27540 27550"] [--files "a.ts b.js"] [--san] [--windows]
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const root = process.cwd()
const out = resolve(process.env.ROWS_OUT ?? join(root, 'node_modules/.cache/rows-out'))
mkdirSync(out, { recursive: true })
const args = process.argv.slice(2)
const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] ?? '' : '')
const words = (s) => s.split(/[\s,]+/).filter(Boolean)
const san = args.includes('--san')
const REPEAT = 20
const windows = process.platform === 'win32'

const entry = /\.(ts|js|mjs|cjs)$/
function find(row) {
  const dir = join(root, 'tests/corpus')
  const hits = readdirSync(dir).filter((n) => n === row || n.startsWith(row + '-') || n.replace(entry, '') === row)
  const files = hits.flatMap((n) => {
    const p = join(dir, n)
    if (!statSync(p).isDirectory()) return entry.test(n) ? [p] : []
    return ['ts', 'js', 'mjs', 'cjs'].map((e) => join(p, `main.${e}`)).filter(existsSync)
  })
  return files
}
const programs = []
const missing = []
for (const row of words(value('--rows'))) {
  const f = find(row)
  if (f.length === 0) missing.push(`row ${row}`)
  programs.push(...f)
}
for (const f of words(value('--files'))) {
  if (existsSync(join(root, f))) programs.push(join(root, f))
  else missing.push(`file ${f}`)
}
if (missing.length > 0 || programs.length === 0) {
  console.log(`ERROR: not found in this tree: ${missing.join(', ') || '(no row and no file was named)'}`)
  process.exit(2)
}

const posixOnly = existsSync(join(root, 'tests/harness/posix-only-corpus.ts')) ? readFileSync(join(root, 'tests/harness/posix-only-corpus.ts'), 'utf8') : ''
const head = (file) => readFileSync(file, 'utf8').split('\n', 2).map((l) => l.trimEnd())
const has = (file, re) => head(file).some((l) => re.test(l))
const env = { ...process.env, SCRIPTC_TEST_ENV: 'from-harness', ASAN_OPTIONS: 'detect_leaks=0' }

function run(cmd, argv, timeout) {
  return new Promise((done) => {
    const child = spawn(cmd, argv, { cwd: root, env, timeout })
    const stdout = []
    const stderr = []
    child.stdout.on('data', (d) => stdout.push(d))
    child.stderr.on('data', (d) => stderr.push(d))
    child.on('error', (e) => done({ stdout: Buffer.concat(stdout), stderr: Buffer.from(String(e)), code: 'spawn-error' }))
    child.on('close', (code, signal) => done({ stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), code: signal ?? code }))
    child.stdin.end()
  })
}

async function node(file) {
  const src = readFileSync(file, 'utf8')
  const transform = has(file, /^\/\/ @transform-types\s*$/) || /\benum\s+[A-Za-z_$]/.test(src)
  let target = file
  if (has(file, /^\/\/ @tsc-decorators\s*$/)) {
    const ts = createRequire(join(root, 'package.json'))('typescript')
    target = file.replace(entry, '.rows-oracle.mjs')
    writeFileSync(target, ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)
  }
  const shim = (n) => ['--require', join(root, 'tests/harness', n)]
  return run('node', [
    // Node's own note about a .ts file outside a "type" package is not program output; every other stderr line still counts
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    ...(transform ? ['--experimental-transform-types', '--disable-warning=ExperimentalWarning'] : []),
    ...(has(file, /^\/\/ @no-deprecation\s*$/) ? ['--no-deprecation'] : []),
    ...shim('comptime-shim.cjs'), ...shim('island-shim.cjs'), target
  ], 120000)
}

const stderrText = (buf, sanitized) => {
  let lines = buf.toString('utf8').split('\n')
  if (sanitized) lines = lines.filter((l) => !l.startsWith('scriptc RC audit skipped:') && !/^scriptc RC audit: \d+ coroutine\(s\) abandoned$/.test(l) && !/^==\d+==WARNING: ASan doesn't fully support/.test(l))
  return lines.join('\n').replace(/\(node:\d+\)/g, '(node:PID)')
}
const clip = (s) => (s.length > 1500 ? s.slice(0, 1500) + `... (${s.length} chars)` : s)
function diff(label, want, got) {
  const a = want.split('\n')
  const b = got.split('\n')
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return [`  ${label} differs from line ${i + 1} (node ${a.length} lines, native ${b.length})`, ...a.slice(i, i + 8).map((l) => `    node   | ${clip(l)}`), ...b.slice(i, i + 8).map((l) => `    native | ${clip(l)}`)].join('\n')
}

let serial = 0
async function native(file, backend, sanitized, oracle, expected) {
  // a directory per build: the compiler writes main.c / main.ll beside -o, and every directory program is called main
  const dir = join(out, `p${serial++}-${backend}${sanitized ? '-san' : ''}`)
  mkdirSync(dir, { recursive: true })
  const bin = join(dir, `prog${windows ? '.exe' : ''}`)
  const flags = [...(sanitized ? ['--sanitize'] : []), ...(has(file, /^\/\/ @dynamic\s*$/) ? ['--dynamic'] : [])]
  const b = await run('node', [join(root, 'packages/cli/dist/main.js'), 'build', file, '--backend', backend, '-o', bin, ...flags], 900000)
  if (b.code !== 0) return { cell: 'BUILD', log: `  build exit ${b.code}\n${(b.stdout.toString() + b.stderr.toString()).split('\n').slice(0, 30).join('\n')}` }
  const problems = []
  let r
  const shown = new Map()
  for (let i = 0; i < REPEAT; i++) {
    r = await run(bin, [], 120000)
    const line = `exit ${r.code}, ${r.stdout.toString().split('\n').filter((l) => /^(mid-flight|served)/.test(l)).join(' | ')}`
    shown.set(line, (shown.get(line) ?? 0) + 1)
    if (!r.stdout.equals(oracle.stdout) || r.code !== oracle.code || stderrText(r.stderr, sanitized) !== stderrText(oracle.stderr, sanitized)) { problems.push(`  run ${i + 1} of ${REPEAT} differs`); break }
  }
  console.log(`NATIVE ${file.slice(root.length + 1)} [${backend}${sanitized ? ' san' : ''}]: ${[...shown].map(([k, n]) => `${n} x ${k}`).join(' ; ')}`)
  if (!r.stdout.equals(oracle.stdout)) problems.push(diff('stdout', oracle.stdout.toString('utf8'), r.stdout.toString('utf8')))
  // as the corpus harness: stderr is part of the contract for programs that exit 0; an uncaught throw's report format differs by design
  if (expected === 0 && stderrText(r.stderr, sanitized) !== stderrText(oracle.stderr, sanitized)) problems.push(diff('stderr', stderrText(oracle.stderr, sanitized), stderrText(r.stderr, sanitized)))
  if (r.code !== oracle.code) problems.push(`  exit code: node ${oracle.code}, native ${r.code}\n${clip(r.stderr.toString('utf8'))}`)
  return problems.length === 0 ? { cell: 'ok' } : { cell: 'DIFF', log: problems.join('\n') }
}

const table = []
let failed = 0
// the first program alone (it warms the runtime object cache), then three at a time
for (let at = 0, size = 1; at < programs.length; at += size, size = at === 1 ? 3 : size) {
  const batch = programs.slice(at, at + size)
  await Promise.all(batch.map(async (file) => {
    const name = file.slice(root.length + 1).replace(/\\/g, '/')
    if (windows && name.startsWith('tests/corpus/') && posixOnly.includes(name.slice('tests/corpus/'.length))) {
      table.push([name, 'posix-only, skipped', '-', '-', '-'])
      return
    }
    const oracle = await node(file)
    for (let i = 1; i < REPEAT; i++) {
      const again = await node(file)
      if (!again.stdout.equals(oracle.stdout) || again.code !== oracle.code || !again.stderr.toString().replace(/\(node:\d+\)/g, '').length !== !oracle.stderr.toString().replace(/\(node:\d+\)/g, '').length) { console.log(`--- ${name} [node]\n  run ${i + 1} of ${REPEAT} differs: exit ${again.code}\n${again.stdout}`); failed++; break }
    }
    console.log(`REPEAT ${name}: node ${REPEAT} runs, exit ${oracle.code}, ${oracle.stdout.toString().split('\n').filter((l) => /^(mid-flight|served)/.test(l)).join(' | ')}`)
    const declared = head(file).map((l) => /^\/\/ @exit:\s*(\d+)$/.exec(l)).find(Boolean)
    const expected = declared ? Number(declared[1]) : 0
    const nodeCell = oracle.code === expected ? 'ok' : `exit ${oracle.code}, want ${expected}`
    const cells = []
    const logs = []
    for (const [backend, sanitized] of [['c', false], ['llvm', false], ...(san && !windows ? [['c', true], ['llvm', true]] : [])]) {
      const r = await native(file, backend, sanitized, oracle, expected)
      cells.push(r.cell)
      if (r.log) logs.push(`--- ${name} [${backend}${sanitized ? ' san' : ''}]\n${r.log}`)
    }
    if (nodeCell !== 'ok') logs.push(`--- ${name} [node]\n  exit ${oracle.code}\n${clip(oracle.stderr.toString('utf8'))}`)
    if (logs.length > 0) {
      failed++
      console.log(logs.join('\n'))
    }
    table.push([name, nodeCell, cells[0], cells[1], cells.length > 2 ? `${cells[2]}/${cells[3]}` : '-'])
  }))
}
table.sort((a, b) => a[0].localeCompare(b[0]))
console.log(`\nrow | node | c | llvm | san (c/llvm)`)
for (const r of table) console.log(r.join(' | '))
console.log(`${table.length} programs, ${failed} failed`)
if (table.length !== programs.length) {
  console.log(`ERROR: ${programs.length} programs were named and ${table.length} ran`)
  failed++
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| row | node | c | llvm | san |\n|---|---|---|---|---|\n${table.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n`)
process.exit(failed === 0 ? 0 : 1)
