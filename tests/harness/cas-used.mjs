/* CI: the compiled-program cache carries forward only what a run used.
 *   node tests/harness/cas-used.mjs mark <stamp>          right after the restore
 *   node tests/harness/cas-used.mjs prune <cas> <stamp>   before the save
 *   ... prune <cas> <stamp> --drop=bin,early-build         those directories go whole: not worth their bytes in the 10 GB a repository holds
 * Every cache hit bumps the entry's mtime (cc.ts, early-cache.ts, differential-suite.ts) and a restore keeps the archived mtimes, so a file older
 * than the stamp was neither read nor written by this run. obj/ stays whole when no object at all was touched: a run whose binaries all hit says
 * nothing about which runtime objects the next miss needs. Without a stamp nothing is removed. */
import { existsSync, readdirSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [mode, first, second, third] = process.argv.slice(2);
const dropped = new Set(third?.startsWith("--drop=") ? third.slice("--drop=".length).split(",") : []);

function walk(dir, out) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, ent.name);
    if (ent.isDirectory()) walk(path, out);
    else if (ent.isFile()) {
      const s = statSync(path);
      out.push({ path, size: s.size, mtime: s.mtimeMs });
    }
  }
  return out;
}

function dropEmptyDirs(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const path = join(dir, ent.name);
    dropEmptyDirs(path);
    if (readdirSync(path).length === 0) rmdirSync(path);
  }
}

const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;

if (mode === "mark" && first !== undefined) {
  writeFileSync(first, "");
} else if (mode === "prune" && second !== undefined) {
  if (!existsSync(first)) console.log("cas: absent");
  else {
    const since = existsSync(second) ? statSync(second).mtimeMs : null;
    const files = walk(first, []);
    const topOf = (f) => f.path.slice(first.length + 1).split(/[\\/]/)[0];
    const keepObj = !files.some((f) => topOf(f) === "obj" && since !== null && f.mtime >= since);
    const sizes = new Map();
    let removed = 0;
    for (const f of files) {
      const top = topOf(f);
      const row = sizes.get(top) ?? { before: 0, after: 0 };
      sizes.set(top, row);
      row.before += f.size;
      if (!dropped.has(top) && (since === null || f.mtime >= since || (top === "obj" && keepObj))) row.after += f.size;
      else {
        unlinkSync(f.path);
        removed += 1;
      }
    }
    dropEmptyDirs(first);
    const total = (key) => [...sizes.values()].reduce((n, row) => n + row[key], 0);
    console.log(`cas: before=${mb(total("before"))} after=${mb(total("after"))} removed=${removed}${since === null ? " (no stamp: nothing removed)" : ""}`);
    for (const [top, row] of [...sizes].sort()) console.log(`cas:   ${top} ${mb(row.before)} -> ${mb(row.after)}`);
  }
} else {
  console.error("usage: cas-used.mjs mark <stamp> | prune <cas> <stamp>");
  process.exit(2);
}
