// Preloaded by build.sh (needs --expose-gc): each compile phase's time (phase-tap.ts) and the heap before and after a
// forced full collection at its end.
let n = 0;
globalThis.__scrPhaseTap = (name, ms) => {
  const used = process.memoryUsage().heapUsed;
  global.gc();
  const mem = process.memoryUsage();
  const mb = (b) => Math.round(b / 1048576);
  if (name !== "cc") process.stdout.write(`ABTAP ${n++}-${name} ms=${Math.round(ms)} used=${mb(used)}MB live=${mb(mem.heapUsed)}MB rss=${mb(mem.rss)}MB\n`);
  if (process.env.AB_EMIT_ONLY && String(name).startsWith("emit")) {
    require("node:fs").writeSync(1, `ABEXIT maxrss=${process.resourceUsage().maxRSS}kB\n`);
    process.exit(0);
  }
};
