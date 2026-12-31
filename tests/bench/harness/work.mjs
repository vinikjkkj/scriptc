// Work counts of one callgrind run. Two arms are comparable only when they did the same work: the sender-key check of a group send is shared by
// the sends in flight (zapo's PromiseDedup), so how many times a burst reads the group's ~500 rows depends on timing (2026-12-28). A pair whose
// reloads, row reads or toUserJid calls differ by more than 0.1% is VOID: rerun it. scr_sha256_blocks moves by 3% between runs of the SAME code on
// pg, so it is not a VOID criterion: its calls and self Ir are printed and the Ir without it is given.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const COUNTED = {
  reloads: /^sc_(as|f)___\w*SenderKey\w*Store_getDeviceSenderKeyDistributions/,
  rows: /parseRow|(Binary|Text)Row_next/,
  toUserJid: /toUserJid/,
  sha_calls: /^scr_sha256_blocks/,
}
const COMPARED = ['reloads', 'rows', 'toUserJid']
export function parseWork(text) {
  const names = new Map(), calls = new Map()
  let fn = null, cfn = null, sha = null, afterCalls = false, shaIr = 0, total = 0
  for (const line of text.split('\n')) {
    const m = /^(c?fn)=\((\d+)\)(?: (.*))?$/.exec(line)
    if (m) {
      if (m[3]) { names.set(m[2], m[3].trimEnd().replace(/_x\d+/g, '')); if (COUNTED.sha_calls.test(m[3])) sha = m[2] }
      if (m[1] === 'fn') fn = m[2]; else cfn = m[2]
    } else if (line.startsWith('calls=')) { calls.set(cfn, (calls.get(cfn) ?? 0) + Number(line.slice(6).split(' ')[0])); afterCalls = true
    } else if (/^[0-9+*-]/.test(line)) {
      // the cost line after calls= is the callee's inclusive cost, not this function's own
      if (!afterCalls && sha !== null && fn === sha) shaIr += Number(line.split(' ')[1] ?? 0)
      afterCalls = false
    } else if (line.startsWith('totals:') || line.startsWith('summary:')) total = Number(line.split(' ')[1])
  }
  const out = { sha_Ir: shaIr, Ir_wo_sha: total - shaIr }
  for (const [k, re] of Object.entries(COUNTED)) out[k] = [...calls].reduce((t, [id, n]) => t + (re.test(names.get(id) ?? '') ? n : 0), 0)
  return out
}
export const readWork = (path) => { try { return parseWork(readFileSync(path, 'utf8')) } catch { return null } }
export const workLine = (w) => `reloads=${w.reloads} rows=${w.rows} toUserJid=${w.toUserJid} sha_calls=${w.sha_calls} sha_Ir=${w.sha_Ir} Ir_wo_sha=${w.Ir_wo_sha}`
export function workPair(base, cand) {
  if (!base || !cand) return 'VOID (counts missing)'
  const bad = COMPARED.filter((k) => Math.abs(cand[k] - base[k]) > 0.001 * Math.max(base[k], cand[k]))
  const d = base.Ir_wo_sha ? (100 * (cand.Ir_wo_sha / base.Ir_wo_sha - 1)).toFixed(2) : '?'
  return bad.length ? `VOID (${bad.map((k) => `${k} ${base[k]}/${cand[k]}`).join(', ')})` : `EQUAL Ir_wo_sha ${d}%`
}
// Positive control: the same text with one extra reload of 500 rows must read VOID, and against itself EQUAL.
export function control() {
  const t = (reloads) => ['fn=(1) main', 'cfn=(2) sc_as__x25__x25_m1_WaSenderKeyPgStore_getDeviceSenderKeyDistributions', `calls=${reloads} 0`, '1 10',
    'cfn=(3) sc_f___m2_parseRow', `calls=${reloads * 500} 0`, '1 10', 'fn=(4) scr_sha256_blocks_shani', '1 70', 'totals: 1000'].join('\n')
  const a = parseWork(t(98)), b = parseWork(t(99))
  const unequal = workPair(a, b), equal = workPair(a, a)
  const ok = unequal.startsWith('VOID') && equal.startsWith('EQUAL') && a.reloads === 98 && a.rows === 49000 && a.sha_Ir === 70 && a.Ir_wo_sha === 930
  console.log(`WORKCONTROL ${ok ? 'ok' : 'FAILED'}: forced pair -> ${unequal}; same pair -> ${equal}`)
  return ok
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.argv[2] === '--control') process.exit(control() ? 0 : 1)
  const [a, b] = process.argv.slice(2).map(readWork)
  console.log(workLine(a)); if (b) { console.log(workLine(b)); console.log(workPair(a, b)) }
}
