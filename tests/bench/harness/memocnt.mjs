/* memocnt.mjs (LAB): the counters a patched arm keeps in a mapped file (LAB_CNT): calls, hits, misses, field reads reused, statements compared, mismatches. */
import { readFileSync } from 'node:fs'
export const cntRead = (f) => { try { const b = readFileSync(f); return Array.from({ length: 6 }, (_, i) => Number(b.readBigUInt64LE(i * 8))) } catch { return [0, 0, 0, 0, 0, 0] } }
export const cntLine = (arm, a, b, msgs) => `CNT ${arm}: calls=${((b[0] - a[0]) / msgs).toFixed(1)} hits=${((b[1] - a[1]) / msgs).toFixed(1)} misses=${((b[2] - a[2]) / msgs).toFixed(1)} reads-reused=${((b[3] - a[3]) / msgs).toFixed(1)} compared=${b[4]} mismatches=${b[5]}`
export const BIN = { m: 'm', m2: 'm2', m0: 'm', p: 'p', pplant: 'p' }
export const ARMENV = { m0: { LAB_MEMO: '0' }, pplant: { LAB_PLANT: '1' } }
