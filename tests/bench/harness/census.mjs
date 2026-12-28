import { readFileSync } from "node:fs";
const [name, path] = process.argv.slice(2);
const seen = new Map(), casts = new Map();
let flows = 0, ending = 0;
for (const l of readFileSync(path, "utf8").split("\n")) {
  if (!l) continue;
  const r = JSON.parse(l);
  if (r.kind === "cast") {
    let at = `${r.file}@${r.start}`;
    try { at = `${r.file.replace(/^.*?(node_modules|provenance[^/]*|\.bench-work)\//, "")}:${readFileSync(r.file, "utf8").slice(0, r.start).split("\n").length}`; } catch {}
    casts.set(`${at} ${r.view ? "KEEPS(view)" : r.index ? "KEEPS(index)" : "DROPS"} to={${r.to.join(",")}}`, true);
    continue;
  }
  if (r.kind !== "flow") continue;
  flows++;
  if (r.dropped.length === 0) continue;
  ending++;
  let at = `${r.file}:?`;
  try { at = `${r.file.replace(/^.*?(node_modules|provenance[^/]*|\.bench-work)\//, "")}:${readFileSync(r.file, "utf8").slice(0, r.start).split("\n").length}`; } catch { at = `${r.file}@${r.start}`; }
  seen.set(`${at} drops=${r.dropped.join(",")} to={${r.to.join(",")}}${r.literal ? " LITERAL" : ""}`, true);
}
console.log(`CENSUS TOTAL ${name} flows=${flows} ending-members=${ending} distinct=${seen.size}`);
for (const k of [...seen.keys()].sort()) console.log(`CENSUS SITE ${name} ${k.slice(0, 600)}`);
console.log(`CENSUS CASTTOTAL ${name} distinct=${casts.size} dropping=${[...casts.keys()].filter((k) => k.includes(" DROPS ")).length}`);
for (const k of [...casts.keys()].sort()) console.log(`CENSUS CAST ${name} ${k.slice(0, 600)}`);
