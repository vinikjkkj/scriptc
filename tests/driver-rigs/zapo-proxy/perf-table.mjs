// perf-table.mjs <out-dir> <driver>: medians of the PERF lines of the Node and binary runs, side by side.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [dir, driver] = process.argv.slice(2);
const runs = (arm) =>
  readdirSync(dir)
    .filter((name) => name.startsWith(`${driver}.${arm}.`) && name.endsWith(".out"))
    .map((name) => /^PERF (.*)$/m.exec(readFileSync(join(dir, name), "utf8"))?.[1])
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const node = runs("node");
const bin = runs("bin");
const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const row = (label, pick) => {
  const all = (arm) => arm.map(pick);
  const n = median(all(node));
  const b = median(all(bin));
  const ratio = n > 0 ? (b / n).toFixed(2) : "-";
  console.log(`${label.padEnd(30)} node ${String(n).padStart(8)} [${all(node).join(" ")}]  bin ${String(b).padStart(8)} [${all(bin).join(" ")}]  bin/node ${ratio}${b > n ? "  ABOVE" : ""}`);
};
console.log(`${driver}: ${node.length} Node runs, ${bin.length} binary runs; median [every run]`);
row("cpu_self whole run ms", (r) => r.cpuMs);
row("peak RSS whole run kB", (r) => r.peakKb);
row("wall ms", (r) => r.wallMs);
for (const step of Object.keys(node[0].steps)) {
  row(`${step}: cpu_self ms`, (r) => r.steps[step]?.cpuMs);
  row(`${step}: peak RSS kB`, (r) => r.steps[step]?.peakKb);
  row(`${step}: RSS after kB`, (r) => r.steps[step]?.rssKb);
}
for (const n of Object.keys(node[0].checkpoints)) {
  for (const key of ["sockets", "fds", "timers", "listeners", "threads", "rssKb"]) row(`after cut ${n}: ${key}`, (r) => r.checkpoints[n]?.[key]);
}
