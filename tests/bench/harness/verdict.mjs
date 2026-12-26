// verdict.mjs RESULT_DIR: one line per arm saying whether each of its runs ended well, from results.json (run.mjs and rest-run.mjs). Exit 1 when an arm
// has a rep that exited non-zero (or, for a messaging arm, printed no scenario JSON; for a REST arm, left the scenario incomplete), or when there are no
// results at all. A Node rep that failed once and passed on its retry is not a failure.
import { readFileSync } from 'node:fs'
let results = null
try { results = JSON.parse(readFileSync(`${process.argv[2]}/results.json`, 'utf8')) } catch {}
if (!results || !results.runs?.length) { console.log('RUN none rc=1 no results.json'); process.exit(1) }
let bad = 0
for (const label of new Set(results.runs.map((r) => r.label))) {
  const rs = results.runs.filter((r) => r.label === label)
  const failed = rs.filter((r) => r.exit !== 0 || r.parity_md5 === 'NOPARSE' || r.complete === false)
  if (failed.length) bad++
  console.log(`RUN ${label} rc=${failed.length ? 1 : 0} reps=${rs.length} failed=${failed.length} exit=${rs.map((r) => r.exit).join(',')}`)
}
process.exit(bad ? 1 : 0)
