// reduce.js <wt> <dir with p0.ts, proto.ts, spec/proto/*>: shrink spec/proto/index.js while Node exits 0 and the compiled program dies by a signal.
const fs = require('fs'), path = require('path'), { spawn, spawnSync } = require('child_process')
const [wt, dir] = process.argv.slice(2).map((x) => path.resolve(x))
const ts = require(path.join(wt, 'node_modules/typescript'))
const cli = path.join(wt, 'packages/cli/dist/main.js')
const work = '/tmp/red'; fs.mkdirSync(work, { recursive: true })
const run = (cmd, args, cwd, ms) => new Promise((end) => {
  const p = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''; p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { out += d })
  const t = setTimeout(() => p.kill('SIGKILL'), ms) // our own child
  p.on('close', (code, sig) => { clearTimeout(t); end({ code, sig, out }) })
})
const MAIN = `import { proto } from './proto'\nconsole.log('up', typeof proto)\n`
const tsconfig = fs.readFileSync(path.join(dir, 'tsconfig.json'))
function lay(slot, src, main) {
  const d = `${work}/${slot}`; fs.mkdirSync(`${d}/spec/proto`, { recursive: true })
  fs.writeFileSync(`${d}/p0.ts`, main); fs.writeFileSync(`${d}/tsconfig.json`, tsconfig)
  for (const f of ['proto.ts', 'spec/proto/index.d.ts', 'spec/proto/package.json']) fs.copyFileSync(`${dir}/${f}`, `${d}/${f}`)
  fs.writeFileSync(`${d}/spec/proto/index.js`, src)
  return d
}
async function test(slot, src, main, { backend = 'c', flags = ['--provenance-sources'], needNode = true, why = false } = {}) {
  const d = lay(slot, src, main)
  if (needNode) {
    const n = await run('node', ['-e', "require('./spec/proto/index.js')"], d, 20000)
    if (n.code !== 0) return why ? { node: n.out } : false
  }
  const b = await run('node', [cli, 'build', 'p0.ts', '--backend', backend, ...flags, '-o', 'p0.bin'], d, 600000)
  if (b.code !== 0) return why ? { build: b.out } : false
  const r = await run(`${d}/p0.bin`, [], d, 30000)
  const died = r.sig === 'SIGSEGV' || r.sig === 'SIGABRT' || r.code === 139 || r.code === 134
  return why ? { died, code: r.code, sig: r.sig, out: r.out } : died
}
function format(text) {
  const sf = ts.createSourceFile('i.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  return ts.createPrinter().printFile(sf)
}
// candidates, largest first: a statement, one arm of a comma expression, an object property, a variable declaration, the body of a function
function candidates(src) {
  const sf = ts.createSourceFile('i.js', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const out = []
  const cut = (a, b, rep = '') => out.push({ a, b, rep, n: b - a - rep.length })
  const list = (els) => els.forEach((e, i) => { if (els.length > 1) cut(i === 0 ? e.getStart(sf) : els[i - 1].end, i === 0 ? els[1].getStart(sf) : e.end); else cut(e.getStart(sf), e.end) })
  const walk = (n) => {
    if (n.statements) for (const s of n.statements) cut(s.getStart(sf), s.end)
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.CommaToken) { cut(n.left.getStart(sf), n.right.getStart(sf)); cut(n.left.end, n.right.end) }
    if (ts.isObjectLiteralExpression(n)) list(n.properties)
    if (ts.isVariableDeclarationList(n)) list(n.declarations)
    if (ts.isFunctionLike(n) && n.body && ts.isBlock(n.body) && n.body.statements.length) cut(n.body.getStart(sf), n.body.end, '{}')
    if (ts.isConditionalExpression(n)) { cut(n.getStart(sf), n.end, n.whenTrue.getText(sf)); cut(n.getStart(sf), n.end, n.whenFalse.getText(sf)) }
    if (ts.isIfStatement(n)) cut(n.getStart(sf), n.end, n.thenStatement.getText(sf))
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out.filter((c) => c.n > 2).sort((x, y) => y.n - x.n)
}
// the adapter the sanitizer names, its callers and the line it died on, from the kept C
async function detail(src) {
  const d = lay(8, src, MAIN)
  process.env.SCRIPTC_PROF_CFLAGS = '-g'
  const b = await run('node', [cli, 'build', 'p0.ts', '--backend', 'c', '--provenance-sources', '--sanitize', '--keep-c', '-o', 'p0.bin'], d, 600000)
  const r = await run(`${d}/p0.bin`, [], d, 60000)
  delete process.env.SCRIPTC_PROF_CFLAGS
  console.log(`DETAIL build=${b.code} run=${r.code} sig=${r.sig}`)
  console.log(r.out.split('\n').slice(0, 40).map((l) => 'DSAN ' + l.slice(0, 240)).join('\n'))
  const cfiles = String(spawnSync('find', [d, '-name', '*.c'], { encoding: 'utf8' }).stdout).split('\n').filter(Boolean)
  const names = [...new Set([...r.out.matchAll(/ in (sc_[A-Za-z0-9_]+)/g)].map((m) => m[1]))].slice(0, 6)
  console.log(`DETAIL cfiles=${cfiles.join(',')} names=${names.join(',')}`)
  for (const f of cfiles) {
    const L = fs.readFileSync(f, 'utf8').split('\n')
    for (const n of names) {
      const word = new RegExp('\\b' + n + '\\b')
      const i = L.findIndex((l) => word.test(l) && /^[^ ].*\{\s*$/.test(l))
      if (i >= 0) { const e = L.findIndex((l, k) => k > i && l === '}'); console.log(L.slice(i, Math.min(i + 60, e + 1)).map((l) => 'CSRC ' + l.slice(0, 220)).join('\n')) }
      console.log(L.map((l, k) => (word.test(l) && k !== i ? `CUSE ${n} ${k}: ${l.trim().slice(0, 200)}` : null)).filter(Boolean).slice(0, 6).join('\n'))
    }
  }
}
const apply = (s, c) => s.slice(0, c.a) + c.rep + s.slice(c.b)
;(async () => {
  const t0 = Date.now(), JOBS = 4, LIMIT = Number(process.env.LIMIT_MIN || 70) * 60000
  let src = fs.readFileSync(`${dir}/spec/proto/index.js`, 'utf8')
  await detail(src)
  for (const [name, opt] of [['as kept, C', {}], ['as kept, C, no --provenance-sources', { flags: [] }], ['as kept, C, sanitized', { flags: ['--provenance-sources', '--sanitize'] }]]) {
    for (const [mn, main] of [['p0', fs.readFileSync(`${dir}/p0.ts`, 'utf8')], ['import only', MAIN]]) {
      const r = await test(0, src, main, { ...opt, why: true, needNode: false })
      console.log(`CRASH [${name}] [${mn}] ${r.build ? 'BUILDFAIL ' + r.build.split('\n').filter((l) => /error/.test(l)).slice(0, 3).join(' | ') : `code=${r.code} sig=${r.sig} died=${r.died}`}`)
      if (r.out && /Sanitizer|runtime error|assert/.test(r.out)) console.log(r.out.split('\n').slice(0, 45).map((l) => 'SAN ' + l.slice(0, 220)).join('\n'))
    }
  }
  if (!(await test(0, src, MAIN))) { console.log('CRASH not reproduced as a reduction start (node, build or signal)'); process.exit(1) }
  console.log(`REDUCE start ${src.length} bytes`)
  let progressed = true
  while (progressed && Date.now() - t0 < LIMIT) {
    progressed = false
    const cs = candidates(src)
    for (let i = 0; i < cs.length && Date.now() - t0 < LIMIT; i += JOBS) {
      const batch = cs.slice(i, i + JOBS).map((c, k) => ({ c, s: apply(src, c), k }))
      const res = await Promise.all(batch.map((b) => test(b.k + 1, b.s, MAIN)))
      const win = batch.find((b, k) => res[k])
      if (win) { src = win.s; progressed = true; console.log(`REDUCE ${src.length} bytes after ${Math.round((Date.now() - t0) / 1000)} s`); break }
    }
  }
  console.log(`REDUCE ${progressed ? 'TIME LIMIT' : 'fixed point'} ${src.length} bytes, ${src.split('\n').length} lines`)
  for (let q = 0; q < src.length && q < 6000; q += 150) console.log('TEXT ' + JSON.stringify(src.slice(q, q + 150)))
  await detail(src)
  for (const [name, opt] of [['C', {}], ['llvm', { backend: 'llvm' }], ['C no --provenance-sources', { flags: [] }], ['C sanitized', { flags: ['--provenance-sources', '--sanitize'] }]]) {
    const r = await test(9, src, MAIN, { ...opt, why: true, needNode: false })
    console.log(`FINAL [${name}] ${r.build ? 'BUILDFAIL ' + r.build.split('\n').filter((l) => /error/.test(l)).slice(0, 3).join(' | ') : `code=${r.code} sig=${r.sig} died=${r.died}`}`)
    if (r.out) console.log(r.out.split('\n').slice(0, 45).map((l) => 'FSAN ' + l.slice(0, 220)).join('\n'))
    if (name === 'C') { const g = spawnSync('gdb', ['-batch', '-ex', 'run', '-ex', 'bt 20', `${work}/9/p0.bin`], { encoding: 'utf8' }); console.log(String(g.stdout).split('\n').filter((l) => /^#|signal/.test(l)).map((l) => 'GDB ' + l.slice(0, 220)).join('\n')) }
  }
})()
