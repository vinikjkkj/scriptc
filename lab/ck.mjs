// LLVM emission of every corpus program with SCRIPTC_UNION_CHECK=1; nothing native is built (SCRIPTC_CC names no compiler).
import { readdirSync, readFileSync, rmSync, mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const [mode, part, parts, listFile] = process.argv.slice(2)
const corpus = resolve('tests/corpus')
const all = listFile ? readFileSync(listFile, 'utf8').split('\n').filter(Boolean) : readdirSync(corpus, { withFileTypes: true }).flatMap((d) => {
  if (d.isDirectory()) { const m = ['ts', 'tsx', 'js', 'cjs', 'mjs'].map((e) => d.name + '/main.' + e).find((f) => existsSync(join(corpus, f))); return m ? [m] : [] }
  return /\.(ts|tsx|js|cjs|mjs)$/.test(d.name) && !d.name.endsWith('.d.ts') ? [d.name] : []
}).sort()
const { compile } = await import(pathToFileURL(resolve('packages/compiler/dist/index.js')))
for (const [i, f] of all.entries()) {
  if (i % Number(parts) !== Number(part)) continue
  const dir = resolve(process.env.OUT, String(i)); mkdirSync(dir, { recursive: true })
  let err = ''
  try { await compile(join(corpus, f), { outDir: dir, outPath: join(dir, 'a'), backend: mode }) } catch (e) { err = String(e.message) }
  const emitted = readdirSync(dir).some((g) => g.endsWith(mode === 'c' ? '.c' : '.ll'))
  console.log(err.startsWith('union check') ? `RED ${f}: ${err.split('\n')[0]}` : emitted ? `ok ${f}` : `NOLL ${f}: ${err.split('\n')[0].slice(0, 160)}`)
  rmSync(dir, { recursive: true, force: true })
}
const { unionCheckStats } = await import(pathToFileURL(resolve('packages/compiler/dist/backend/union-check.js')))
console.log('STATS ' + JSON.stringify(unionCheckStats()))
process.exit(0)
