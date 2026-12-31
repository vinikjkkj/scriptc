/* memocnt.mjs (LAB): the counters a patched arm keeps in a mapped file (LAB_CNT): calls, hits, misses, field reads reused, statements compared, mismatches. */
import { readFileSync } from 'node:fs'
export const cntRead = (f) => { try { const b = readFileSync(f); return Array.from({ length: 8 }, (_, i) => Number(b.readBigUInt64LE(i * 8))) } catch { return [0, 0, 0, 0, 0, 0, 0, 0] } }
export const cntLine = (arm, a, b, msgs) => `CNT ${arm}: ${['calls', 'number-hits', 'string-hits', 'misses', 'other-kinds', 'records-refused'].map((n, i) => `${n}=${((b[i] - a[i]) / msgs).toFixed(1)}`).join(' ')} compared=${b[6]} mismatches=${b[7]}`
export const BIN = { base: 'base', base2: 'base2', m: 'm', m0: 'm', p: 'p', pplant: 'p', pc: 'm' }
export const ARMENV = { m0: { LAB_MEMO: '0' }, pplant: { LAB_PLANT: '1' }, pc: { SCRIPTC_CALLREUSE_STATS: '/tmp/stats-pc' } }
