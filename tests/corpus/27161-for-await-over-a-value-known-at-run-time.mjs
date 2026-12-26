async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}
const later = (v) => new Promise((r) => setTimeout(() => r(v), 5));
let closed = "";
const custom = {
  [Symbol.asyncIterator]() {
    let i = 0;
    return {
      next: async () => (i < 3 ? { value: "c" + i++, done: false } : { done: true }),
      return: async () => { closed += "R"; return { done: true }; },
    };
  },
};
const sync = [later("s0"), "s1"];
async function main() {
  console.log(await collect([1, later(2), 3]));
  console.log(await collect("ab"));
  console.log(await collect(custom), closed);
  console.log(await collect(sync), closed);
  for (const src of [custom, sync]) {
    for await (const c of src) { console.log("first", c); break; }
    console.log("closed", closed);
    try { for await (const c of src) throw new Error("boom " + c); } catch (e) { console.log(e.message, closed); }
  }
  async function first(s) { for await (const [a, b] of s) return a + b; return "none"; }
  console.log(await first([["x", "y"]]), await first([]));
  try { await collect(5); } catch (e) { console.log(e.constructor.name, e.message); }
  const bad = { [Symbol.asyncIterator]() { return { next: async () => 1, return: () => { closed += "B"; return {}; } }; } };
  try { await collect(bad); } catch (e) { console.log(e.constructor.name, e.message, closed); }
  const rej = { [Symbol.asyncIterator]() { return { next: async () => { throw new Error("nx"); }, return: () => { closed += "N"; return {}; } }; } };
  try { await collect(rej); } catch (e) { console.log(e.message, closed); }
  outer: for (let k = 0; k < 2; k++) { for await (const c of [k, k + 1]) { if (c === 1) continue outer; console.log("c", c); } }
}
main().then(() => console.log("done"));
