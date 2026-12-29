/* patch-ladder.mjs <dir> (LAB, a measurement only): in every copy of @zapo-js/store-mysql under <dir> (TS source or dist JS), the batch SELECTs of the
 * session and identity stores take the smallest power of two of slots that holds the keys, capped at BATCH_SIZE, instead of BATCH_SIZE always.
 * Applied to throwaway copies inside a CI job; nothing of the library is edited anywhere else. */
import { readdirSync, readFileSync, realpathSync, writeFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
const root = process.argv[2]
const seen = new Set()
const files = []
const walk = (dir, depth) => {
    if (depth > 14) return
    for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        let st
        try { st = statSync(p) } catch { continue }
        if (st.isDirectory()) {
            const real = realpathSync(p)
            if (!seen.has(real)) { seen.add(real); walk(real, depth + 1) }
        } else if (/^(session|identity)\.store\.(ts|js)$/.test(name) && /store-mysql/.test(realpathSync(p))) files.push(realpathSync(p))
    }
}
walk(realpathSync(root), 0)
let n = 0
for (const f of new Set(files)) {
    const ts = f.endsWith('.ts')
    const num = ts ? ': number' : ''
    let s = readFileSync(f, 'utf8')
    if (s.includes('ladderStep')) continue
    const sites = /session\.store/.test(f) ? 2 : 1
    const swap = (re, to, want) => {
        const got = s.match(new RegExp(re, 'g'))?.length ?? 0
        if (got !== want) { console.error(`patch-ladder: ${f}: ${re} found ${got}, wanted ${want}`); process.exit(2) }
        s = s.replace(new RegExp(re, 'g'), () => to)
    }
    swap(String.raw`const FIXED_ADDR_PLACEHOLDERS = Array\.from\(\s*\{ length: BATCH_SIZE \},\s*\(\) => '\(user = \? AND server = \? AND device = \?\)'\s*\)\.join\(' OR '\);?`,
        `const addrClause = (slots${num}) => Array.from({ length: slots }, () => '(user = ? AND server = ? AND device = ?)').join(' OR ');
const LADDER_SLOTS = [1, 2, 4, 8, 16, 32, 64, 128, BATCH_SIZE];
const LADDER_CLAUSES = LADDER_SLOTS.map(addrClause);
const ladderStep = (keys${num})${num} => { let step = 0; while (LADDER_SLOTS[step] < keys) step += 1; return step; };`, 1)
    swap(String.raw`while \(batch\.length < BATCH_SIZE\)`, `const step = ladderStep(batch.length);
            while (batch.length < LADDER_SLOTS[step])`, sites)
    swap(String.raw`\$\{FIXED_ADDR_PLACEHOLDERS\}`, '${LADDER_CLAUSES[step]}', sites)
    writeFileSync(f, s)
    console.log(`patch-ladder: patched ${f}`)
    n++
}
if (n < 2) { console.error(`patch-ladder: only ${n} files patched under ${root}`); process.exit(3) }
