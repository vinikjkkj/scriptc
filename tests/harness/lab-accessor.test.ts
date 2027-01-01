/* LAB ONLY: an accessor defined on an array index, on main, against Node. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@scriptc/compiler";
import { test } from "vitest";

const SOURCE = `'use strict';
let effects = 0;
function u(x) {
  return JSON.parse('[0]').map(function () { return x; })[0];
}
const list = u([]);
for (let i = 0; i < 751; i++) list.push(u(i % 3 === 0 ? 'abc' : i % 3 === 1 ? 7 : null));
Object.defineProperty(list, '501', { get: function () { effects++; return u('got'); }, enumerable: true });
console.log(list.length, list[500], list[501], list[502], effects);
`;

test.each(["c", "llvm"] as const)("accessor on an array index, %s", async (backend) => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-acc-"));
  const entry = join(dir, "main.cjs");
  writeFileSync(entry, SOURCE);
  const binary = join(dir, "m");
  const r = await compile(entry, { outPath: binary, outDir: dir, backend });
  if (!r.ok) {
    console.log("REFUSED", r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return;
  }
  const ours = spawnSync(binary, [], { encoding: "utf8" });
  const node = spawnSync(process.execPath, [entry], { encoding: "utf8" });
  console.log(`ACC ${backend} node status=${node.status} out=${JSON.stringify(node.stdout)}\nACC ${backend} ours status=${ours.status} out=${JSON.stringify(ours.stdout)} err=${JSON.stringify(ours.stderr)}`);
}, 300_000);
