// Preloaded into the compiler by build.sh (needs --expose-gc): at the end of every compile phase (phase-tap.ts) print the heap
// before and after a forced full collection, the big spaces, and the allocation sites of what survived (V8 sampling heap
// profiler, which drops the samples of collected objects).
const inspector = require("inspector");
const v8 = require("v8");
const session = new inspector.Session();
session.connect();
const post = (method, params) => {
  let out;
  session.post(method, params, (err, res) => {
    if (err) throw err;
    out = res;
  });
  return out;
};
post("HeapProfiler.enable");
post("HeapProfiler.startSampling", { samplingInterval: 1 << 19 });
const mb = (n) => Math.round(n / 1048576);
const say = (s) => process.stdout.write(`HEAPTAP ${s}\n`);
const short = (url) => url.split(/\/(?:dist|node_modules)\//).pop();

function report(label) {
  const before = process.memoryUsage().heapUsed;
  global.gc();
  const mem = process.memoryUsage();
  const spaces = v8.getHeapSpaceStatistics().filter((s) => s.space_used_size > 100 * 1048576)
    .map((s) => `${s.space_name}=${mb(s.space_used_size)}`).join(" ");
  say(`phase=${label} up=${Math.round(process.uptime())}s used=${mb(before)}MB live=${mb(mem.heapUsed)}MB rss=${mb(mem.rss)}MB external=${mb(mem.external)}MB ${spaces}`);
  const { profile } = post("HeapProfiler.getSamplingProfile");
  const bySite = new Map();
  const byFn = new Map();
  const stack = [];
  const walk = (node) => {
    const f = node.callFrame;
    stack.push(`${f.functionName || "(anonymous)"}@${short(f.url)}:${f.lineNumber + 1}`);
    if (node.selfSize > 0) {
      const site = stack.slice(-6).reverse().join(" < ");
      bySite.set(site, (bySite.get(site) || 0) + node.selfSize);
      for (const fr of new Set(stack)) byFn.set(fr, (byFn.get(fr) || 0) + node.selfSize);
    }
    for (const c of node.children) walk(c);
    stack.pop();
  };
  walk(profile.head);
  const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
  for (const [site, size] of top(bySite, 30)) say(`  site ${label} ${mb(size)}MB ${site}`);
  for (const [fn, size] of top(byFn, 45)) say(`  incl ${label} ${mb(size)}MB ${fn}`);
}

let n = 0;
globalThis.__scrPhaseTap = (name) => {
  if (name !== "cc") report(`${n++}-${name}`);
};
