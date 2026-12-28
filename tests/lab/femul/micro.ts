// lab/cpucore: exactness hash and ns per call for zapo's field arithmetic. argv[2] = hash | time | ir
import { feAdd, feMul, feNeg, feSqr, feSub } from './fe.ts'

const mode = process.argv[2]
const dv = new DataView(new ArrayBuffer(8))
let h = 2166136261
let seed = 123456789

function rnd(): number {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 4294967296
}

function value(kind: number): number {
    const r = rnd()
    if (kind === 0) return Math.floor(r * 65536)
    if (kind === 1) return Math.floor((r - 0.5) * 2199023255552)
    if (kind === 2) return (r - 0.5) * 131072
    if (kind === 3) return (r - 0.5) * 1e30
    const k = Math.floor(r * 40)
    if (k === 0) return NaN
    if (k === 1) return -0
    if (k === 2) return Infinity
    if (k === 3) return -Infinity
    if (k === 4) return 65535
    if (k === 5) return 65536
    if (k === 6) return -1
    if (k === 7) return 0
    if (k === 8) return 9007199254740991
    return Math.floor(rnd() * 65536)
}

function fill(x: Float64Array, kind: number): void {
    for (let i = 0; i < x.length; i++) x[i] = value(kind)
}

function mix(x: Float64Array): void {
    for (let i = 0; i < 16; i++) {
        const v = x[i]
        if (v !== v) {
            h = Math.imul(h ^ 2146959360, 16777619)
            continue
        }
        dv.setFloat64(0, v)
        h = Math.imul(h ^ dv.getUint32(0), 16777619)
        h = Math.imul(h ^ dv.getUint32(4), 16777619)
    }
}

const a = new Float64Array(16)
const b = new Float64Array(16)
const o = new Float64Array(16)

function refill(i: number): void {
    const kind = i % 17 === 16 ? 4 : i % 4
    fill(a, kind)
    fill(b, kind)
}

if (mode === 'hash') {
    for (let i = 0; i < 1000000; i++) {
        refill(i)
        feMul(o, a, b)
        mix(o)
        if ((i & 7) === 0) {
            feSqr(o, a)
            mix(o)
            feAdd(o, a, b)
            mix(o)
            feSub(o, a, b)
            mix(o)
            feNeg(o, a)
            mix(o)
        }
    }
    console.log('random', h >>> 0)
    for (let i = 0; i < 20000; i++) {
        refill(i)
        feMul(a, a, b)
        mix(a)
        feMul(a, b, b)
        mix(a)
        feMul(b, a, b)
        mix(b)
        feMul(a, a, a)
        mix(a)
        feSqr(a, a)
        mix(a)
        feAdd(a, a, a)
        mix(a)
        feSub(b, a, b)
        mix(b)
        feNeg(a, a)
        mix(a)
    }
    console.log('aliased', h >>> 0)
    const short = new Float64Array(8)
    const long = new Float64Array(20)
    for (let i = 0; i < 2000; i++) {
        refill(i)
        fill(short, i % 4)
        fill(long, i % 4)
        feMul(o, short, b)
        mix(o)
        feMul(o, a, short)
        mix(o)
        feSqr(o, short)
        mix(o)
        feAdd(o, a, short)
        mix(o)
        feNeg(o, short)
        mix(o)
        feMul(long, long, b)
        mix(long)
        const out = new Float64Array(8)
        feMul(out, a, b)
        for (let k = 0; k < 8; k++) o[k] = out[k]
        mix(o)
    }
    console.log('lengths', h >>> 0)
} else {
    const n = mode === 'ir' ? 20000 : 1000000
    const reps = mode === 'ir' ? 1 : 5
    fill(a, 0)
    fill(b, 0)
    const best = [1e9, 1e9, 1e9, 1e9, 1e9]
    for (let r = 0; r < reps; r++) {
        let t = performance.now()
        for (let i = 0; i < n; i++) {
            feMul(o, a, b)
            a[i & 15] = o[0]
        }
        best[0] = Math.min(best[0], performance.now() - t)
        t = performance.now()
        for (let i = 0; i < n; i++) {
            feSqr(o, a)
            a[i & 15] = o[1]
        }
        best[1] = Math.min(best[1], performance.now() - t)
        t = performance.now()
        for (let i = 0; i < n; i++) {
            feAdd(o, a, b)
            a[i & 15] = o[2] % 65536
        }
        best[2] = Math.min(best[2], performance.now() - t)
        t = performance.now()
        for (let i = 0; i < n; i++) {
            feSub(o, a, b)
            a[i & 15] = o[3] % 65536
        }
        best[3] = Math.min(best[3], performance.now() - t)
        t = performance.now()
        for (let i = 0; i < n; i++) {
            feNeg(o, a)
            a[i & 15] = -o[4]
        }
        best[4] = Math.min(best[4], performance.now() - t)
    }
    console.log(o[0], o[15])
    console.error(
        'NS mul', (best[0] * 1e6) / n, 'sqr', (best[1] * 1e6) / n, 'add', (best[2] * 1e6) / n,
        'sub', (best[3] * 1e6) / n, 'neg', (best[4] * 1e6) / n
    )
}
