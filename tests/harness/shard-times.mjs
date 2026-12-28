/* Writes shard-times.json from the job logs of one full CI run.
 *   gh run view <id> -R <repo> --json jobs -q '.jobs[]|select(.name|startswith("test ("))|.databaseId' |
 *     while read j; do gh api --allow-escape-sequences repos/<repo>/actions/jobs/$j/logs > <dir>/$j.log; done
 *   node tests/harness/shard-times.mjs <dir>
 * files: seconds of each test file, not case-sharded (linux: mean of plain and san). cases: the corpus, npm and server cases of 5 s or more, c and
 * llvm summed. A key the run did not print keeps its old value. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
const out = new URL("./shard-times.json", import.meta.url);
const table = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : {};
const files = { linux: new Map(), win32: new Map() };
const cases = { linux: new Map(), win32: new Map() };
const flavors = { linux: new Set(), win32: new Set() };

for (const name of readdirSync(dir).filter((f) => f.endsWith(".log"))) {
  const text = readFileSync(join(dir, name), "utf8").replace(/\x1b\[[0-9;]*m/g, "");
  const job = /Complete job name: test \((Linux, plain|Linux, san|Windows), /.exec(text)?.[1];
  if (job === undefined) continue;
  const os = job === "Windows" ? "win32" : "linux";
  flavors[os].add(job);
  for (const line of text.split("\n")) {
    const file = /[✓×❯] ((?:tests|packages)\/\S+\.test\.ts) \(\d+ tests?[^)]*\)(?: (\d+)ms)?/.exec(line);
    if (file && !/tests\/harness\/(corpus\/|(npm|server|vercel-e2e)\.test\.ts)/.test(file[1])) {
      const rows = files[os].get(file[1]) ?? new Map();
      rows.set(job, Number(file[2] ?? 0) / 1000);
      files[os].set(file[1], rows);
      continue;
    }
    const one = /✓ (?:llvm differential corpus|differential corpus|npm [^>(]*|server[^>(]*|vercel[^>(]*)(?:\s*\([^)]*\))? > (.*?)(?: \[llvm\])?\s+(\d+)ms/.exec(line);
    if (one) {
      const rows = cases[os].get(one[1]) ?? new Map();
      rows.set(job, (rows.get(job) ?? 0) + Number(one[2]) / 1000);
      cases[os].set(one[1], rows);
    }
  }
}

const mean = (rows) => Math.round(([...rows.values()].reduce((n, t) => n + t, 0) / rows.size) * 10) / 10;
const sorted = (entries) => Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));
for (const os of ["linux", "win32"]) {
  if (flavors[os].size === 0) continue;
  const old = table[os] ?? { files: {}, cases: {} };
  table[os] = {
    files: sorted(Object.entries({ ...old.files, ...Object.fromEntries([...files[os]].map(([k, v]) => [k, mean(v)])) })),
    cases: sorted([...cases[os]].map(([k, v]) => [k, mean(v)]).filter(([, t]) => t >= 5)),
  };
  console.log(`${os}: ${Object.keys(table[os].files).length} files, ${Object.keys(table[os].cases).length} cases`);
}
writeFileSync(out, JSON.stringify(table, null, 1) + "\n");
