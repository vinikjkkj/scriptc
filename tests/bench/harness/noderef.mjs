// noderef.mjs: the Node parity reference. A Node rep that fails or is incomplete is no reference: it is run once more, and if that fails too its
// outputs judge nothing. Verdicts: SAME / DIFFERS against the first good Node rep, 'no-node-ref' when there is none, 'node-failed' for a bad Node rep.
// PLANT_NODE_FAIL=<n> (positive control) replaces the first n Node commands with one that exits 1: 1 = the retry gives the reference, 2 with one rep = no-node-ref.
let plant = Number(process.env.PLANT_NODE_FAIL ?? 0)
export const nodeCommand = (cmd) => (plant > 0 ? (plant--, ['false']) : cmd)
export async function nodeRep(attempt, good, results) {
  let run = await attempt()
  if (good(run)) return run
  console.error(`node reference rep ${run.rep} failed (exit=${run.exit}): retrying once`)
  results.runs.splice(results.runs.indexOf(run), 1)
  ;(results.nodeRetries ??= []).push(run)
  run = await attempt()
  if (!good(run)) console.error(`node reference rep ${run.rep} failed again (exit=${run.exit}): not used as a reference`)
  return run
}
export function judge(runs, key, good) {
  const ref = runs.find((r) => r.label === 'node' && good(r))
  for (const r of runs) r.parity = r.label === 'node' && !good(r) ? 'node-failed' : !ref ? 'no-node-ref' : r[key] === ref[key] ? 'SAME' : 'DIFFERS'
  return ref
}
