/* memocnt.mjs (LAB): the counters a patched arm keeps in a mapped file (LAB_CNT): calls, hits, misses, field reads reused, statements compared, mismatches. */
import { readFileSync } from 'node:fs'
export const cntRead = (f) => { try { const b = readFileSync(f); return Array.from({ length: 8 }, (_, i) => Number(b.readBigUInt64LE(i * 8))) } catch { return [0, 0, 0, 0, 0, 0, 0, 0] } }
export const cntLine = (arm, a, b, msgs) => `CNT ${arm}: calls=${((b[0] - a[0]) / msgs).toFixed(1)} hits=${((b[1] - a[1]) / msgs).toFixed(1)} misses=${((b[2] - a[2]) / msgs).toFixed(1)} value-hits=${((b[3] - a[3]) / msgs).toFixed(1)} compared=${b[4]} mismatches=${b[5]} type-hits=${((b[6] - a[6]) / msgs).toFixed(1)} params-copied=${((b[7] - a[7]) / msgs).toFixed(1)}`
export const BIN = { m: 'm', b: 'b', v: 'v', vv: 'vv', pb: 'pb', pbplant: 'pb', pv: 'pv', pvplant: 'pv', b1: 'b1', b1s: 'b1s', pb1: 'pb1', pb1plant: 'pb1', pb1s: 'pb1s', pb1splant: 'pb1s' }
export const ARMENV = { pbplant: { LAB_PLANT: '2' }, pvplant: { LAB_PLANT: '2' }, pb1plant: { LAB_PLANT: '2' }, pb1splant: { LAB_PLANT: '2' } }
