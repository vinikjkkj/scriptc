/* Did a CI job ever get a runner? GitHub drops a job no hosted runner takes (after about 15 minutes) with the same word, cancelled, it uses for a
 * job that ran past its time limit. Only the first may be asked again: one with a runner or a step has run, and its result stands.
 *   gh api <run attempt>/jobs | node tests/harness/runner-check.mjs "<job name>"
 * prints never_ran=true or never_ran=false; a job that is not in the list is false. */
import { readFileSync } from "node:fs";

export function neverRan(jobs, name) {
  const found = jobs.filter((job) => job.name === name);
  return found.length === 1 && !found[0].runner_name && (found[0].steps ?? []).length === 0;
}

if (process.argv[1]?.endsWith("runner-check.mjs")) {
  console.log(`never_ran=${neverRan(JSON.parse(readFileSync(0, "utf8")).jobs, process.argv[2])}`);
}
