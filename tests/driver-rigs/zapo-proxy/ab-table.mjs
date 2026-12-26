// ab-table.mjs <out-dir> <driver>: medians of the PERF lines of the three arms of one runner, and cand against base paired by turn.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const [dir, driver] = process.argv.slice(2);
const arms = ["node", "base", "cand"];
const runs = Object.fromEntries(arms.map((arm) => [arm, []]));
for (let i = 1; ; i++) {
  const files = arms.map((arm) => join(dir, `${driver}.${arm}.${i}.out`));
  if (!files.every((file) => existsSync(file))) break;
  files.forEach((file, at) => {
    const line = /^PERF (.*)$/m.exec(readFileSync(file, "utf8"))?.[1];
    runs[arms[at]].push(line === undefined ? undefined : JSON.parse(line));
  });
}
const median = (values) => (values.length === 0 ? undefined : [...values].sort((a, b) => a - b)[values.length >> 1]);
const row = (label, pick) => {
  const all = (arm) => runs[arm].map((r) => (r === undefined ? undefined : pick(r)));
  const known = (arm) => all(arm).filter((v) => v !== undefined);
  if (known("base").length === 0) return console.log(`${label.padEnd(28)} unmeasured`);
  const pairs = all("cand").flatMap((v, i) => (v !== undefined && all("base")[i] > 0 ? [v / all("base")[i]] : []));
  console.log(
    `${label.padEnd(28)} ` + arms.map((arm) => `${arm} ${median(known(arm))} [${all(arm).join(" ")}]`).join("  ") +
      `  cand/base paired ${median(pairs)?.toFixed(3)} below in ${pairs.filter((v) => v < 1).length}/${pairs.length}`,
  );
};
console.log(`${driver}: ${runs.base.length} turns; finished ${arms.map((arm) => `${arm} ${runs[arm].filter((r) => r !== undefined).length}`).join(", ")}; median [every turn]`);
for (const step of ["upload", "download"]) {
  row(`${step}: cpu_self ms`, (r) => r.steps[step]?.cpuMs);
  row(`${step}: instructions`, (r) => r.steps[step]?.instructions);
  row(`${step}: peak RSS kB`, (r) => r.steps[step]?.peakKb);
}
row("whole run cpu_self ms", (r) => r.cpuMs);
row("whole run peak RSS kB", (r) => r.peakKb);
row("wall ms", (r) => r.wallMs);
