// Copy the zapo tree's src with its tsconfig path aliases written as relative specifiers (the compiler does not adopt "paths"
// for a plain entry). Only import specifiers change, and Node runs the same copy.
import { cpSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
const [tree, out] = process.argv.slice(2)
for (const d of ['src', 'spec']) cpSync(join(tree, d), join(out, d), { recursive: true })
const paths = JSON.parse(readFileSync(join(tree, 'tsconfig.json'), 'utf8')).compilerOptions.paths
const table = Object.entries(paths).filter(([k]) => k.startsWith('@')).map(([k, v]) => [k, v[0]])
const target = (spec) => {
    for (const [k, v] of table) {
        if (k === spec) return v
        if (k.endsWith('/*') && spec.startsWith(k.slice(0, -1))) return v.slice(0, -1) + spec.slice(k.length - 1)
    }
    return null
}
let n = 0
const walk = (d) => {
    for (const e of readdirSync(d)) {
        const f = join(d, e)
        if (statSync(f).isDirectory()) walk(f)
        else if (f.endsWith('.ts')) {
            const s = readFileSync(f, 'utf8')
            const t = s.replace(/(\bfrom\s+|\bimport\(\s*|^import\s+)'(@[^']+)'/gm, (m, head, spec) => {
                const to = target(spec)
                if (to === null) return m
                let rel = relative(dirname(f), join(out, to)).replaceAll('\\', '/')
                if (!rel.startsWith('.')) rel = './' + rel
                n += 1
                return `${head}'${rel}'`
            })
            if (t !== s) writeFileSync(f, t)
        }
    }
}
walk(join(out, 'src'))
walk(join(out, 'spec'))
console.log(`PROBE rewrote ${n} specifiers`)
