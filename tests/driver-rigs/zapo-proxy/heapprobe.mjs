// The Node arm's live heap after a forced collection, on the signal the peer sends at the end of each round.
import v8 from "node:v8";
import vm from "node:vm";

v8.setFlagsFromString("--expose-gc");
const gc = vm.runInNewContext("gc");
let signals = 0;
// live objects by (type, name) after the collection, at the rounds named in ZAPO_NODE_SNAPS
const snaps = (process.env.ZAPO_NODE_SNAPS ?? "").split(",").map(Number);
let before = null;
async function census() {
  const chunks = [];
  for await (const chunk of v8.getHeapSnapshot()) chunks.push(chunk);
  const s = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const f = s.snapshot.meta.node_fields;
  const types = s.snapshot.meta.node_types[0];
  const [t, n, z] = ["type", "name", "self_size"].map((k) => f.indexOf(k));
  const by = new Map();
  for (let i = 0; i < s.nodes.length; i += f.length) {
    const type = types[s.nodes[i + t]];
    const key = `${type}:${type === "string" || type === "concatenated string" || type === "sliced string" ? "" : s.strings[s.nodes[i + n]].slice(0, 60)}`;
    const v = by.get(key) ?? [0, 0];
    v[0]++;
    v[1] += s.nodes[i + z];
    by.set(key, v);
  }
  return by;
}
process.on("SIGUSR2", async () => {
  const round = ++signals;
  gc();
  gc();
  const m = process.memoryUsage();
  process.stderr.write(`NODEHEAP kind=${process.env.ZAPO_KIND} sessions=${process.env.ZAPO_SESSIONS} heapUsedKB=${m.heapUsed >> 10} externalKB=${m.external >> 10} round=${round}\n`);
  if (!snaps.includes(round)) return;
  const now = await census();
  if (before === null) {
    before = now;
    return;
  }
  const rows = [...new Set([...before.keys(), ...now.keys()])].map((k) => {
    const a = before.get(k) ?? [0, 0];
    const b = now.get(k) ?? [0, 0];
    return [b[0] - a[0], b[1] - a[1], b[0], k];
  });
  const total = rows.reduce((sum, r) => sum + r[1], 0);
  process.stderr.write(`NODEOBJ total growth bytes=${total} rounds=${snaps.join("..")}\n`);
  for (const r of rows.sort((x, y) => y[1] - x[1]).slice(0, 35)) process.stderr.write(`NODEOBJ count=${r[0]} bytes=${r[1]} now=${r[2]} ${r[3]}\n`);
});
