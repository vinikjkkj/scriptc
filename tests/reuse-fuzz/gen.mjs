// Random programs for the call reuse pass: a loop calls one function with arguments from a small set and keeps each result in a fresh array.
// One seed is one case; many cases share one file. Seeded, no dependency. Every line a case prints starts with its seed.
//
// genProgram(seeds, { ts, mode }): mode null is the program under test; a mode string is the same program with the call replaced by a stand-in
// memo written in JS: "reference" keeps the whole rule (its output must equal the plain program's) and each name in MUTANTS drops one condition
// (its output must differ for some seed, or the generator has no power against that defect).

import { genShape } from "./shapes.mjs";

export const SHAPES_FROM = 10000;
export const MUTANTS = ["nopurity", "missfield", "negzero", "noescape", "getterkey", "acrossloops", "noflush"];

function rng(seed) {
  let a = (seed * 0x9e3779b1) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n) => Math.floor(next() * n);
  return { next, int, chance: (p) => next() < p, pick: (l) => l[int(l.length)] };
}

const PRIMS = ["''", "-1", "0", "-0", "NaN", "'1'", "1", "true", "false", "null", "undefined", "'ab'", "['a', 'b'].join('')", "'a\\0b'", "'a\\0c'", "2.5", "'-1'"];

function genCase(seed, ts, mode) {
  const r = rng(seed);
  if (seed >= SHAPES_FROM) return genShape(seed, r);
  const S = `_${seed}`;
  const A = ts ? ": any" : "";
  const bare = !ts && r.chance(0.2);
  // a parameter or local that stays dynamic in JS
  const ANY = ts || bare ? "" : "/** @type {any} */ ";
  const engine = usesEngine(seed);
  const engineMode = engine ? r.pick(["linked", "before", "mid", "mid", "callee", "nested", "between"]) : null;
  const RET = bare || ts ? "" : "/** @returns {any} */\n";
  const exp = ts ? `ex${S}` : "exports";
  const std = mode !== null;
  const mark = std ? "D.e++; " : "";
  const eff = (code) => `{ ${mark}${code} }`;
  const top = [];
  const tags = new Set();
  const note = (t) => tags.add(t);

  top.push(`let B${S} = 0; let G${S} = 0; let V${S} = 0; const L${S}${ts ? ": any" : ""} = [];`);
  top.push(`let mv${S} = 1;`);
  top.push(`${ANY}const cfg${S}${A} = { f: 'c', g: 7 };`);
  top.push(ts ? `const ex${S}: any = { k: 'e' };` : `exports.k${S} = 'e';`);
  top.push(`class P${S} { m(v${A}) { return 'p' + typeof v; } }`);
  top.push(`const inst${S} = new P${S}();`);
  top.push(`const tbl${S}${A} = {\n  string: (v${A}) => 's' + v,\n  number: (v${A}) => 'n' + (v + 1),\n  boolean: (v${A}) => (v ? 'T' : 'F'),\n  undefined: () => 'u',\n  object: (v${A}) => (v === null ? 'N' : 'o'),\n  function: () => 'f',\n};`);

  // the values a callee may compare against, and the pool its arguments come from
  const nPool = 1 + r.int(4);
  const pool = [];
  for (let i = 0; i < nPool; i++) pool.push(r.pick(PRIMS));
  const K = r.pick(pool);
  const isK = K === "NaN" ? "x !== x" : K === "-0" || K === "0" ? `Object.is(x, ${K})` : `x === ${K}`;

  // object arguments
  const hintKind = r.pick(["none", "data", "data", "data", "data", "getter", "proxy", "nully"]);
  const objX = r.chance(0.12) ? r.pick(["valueOf", "data", "getter"]) : null;
  const F1 = r.pick(["1", "2", "-0", "0"]);
  top.push(`${ANY}const h0${S}${A} = { t: 'a', n: ${F1}, w: false, bytes: 1 };`);
  top.push(`${ANY}const h1${S}${A} = { t: 'a', n: ${F1}, w: false, bytes: 2 };`);
  top.push(`${ANY}const h2${S}${A} = { t: ${r.chance(0.5) ? "'a'" : "'b'"}, n: ${r.pick([F1, "3", "0", "-0"])}, w: ${r.chance(0.5)}, bytes: 4 };`);
  const hints = [`h0${S}`, `h1${S}`, `h2${S}`];
  if (hintKind === "getter") {
    note("getterArg");
    top.push(`function mk_hg${S}()${A} { return { t: 'a', get n() { ${mark}G${S}++; return ${r.chance(0.5) ? F1 : `G${S}`}; }, w: false, bytes: 1 }; }`, `${ANY}const hg${S}${A} = mk_hg${S}();`);
    hints.push(`hg${S}`, `hg${S}`);
  }
  if (hintKind === "proxy") {
    note("proxyArg");
    top.push(`${ANY}const hp${S}${A} = new Proxy({ t: 'a', n: ${F1}, w: false, bytes: 1 }, { get(o${A}, k${A}) { ${mark}G${S}++; return o[k]; } });`);
    if (std) top.push(`PROXIES.add(hp${S});`);
    hints.push(`hp${S}`, `hp${S}`);
  }
  if (hintKind === "nully") hints.push("null", "undefined");
  const hasHint = hintKind !== "none";
  if (objX === "valueOf") {
    note("valueOf");
    top.push(`function mk_ox${S}()${A} { return { valueOf() { ${mark}V${S}++; return ${r.pick(["1", "'ab'", `V${S}`])}; } }; }`, `${ANY}const ox${S}${A} = mk_ox${S}();`);
  } else if (objX === "data") {
    note("objectArg");
    top.push(`function mk_ox${S}()${A} { return { n: 5, t: 'z' }; }`, `${ANY}const ox${S}${A} = mk_ox${S}();`);
  } else if (objX === "getter") {
    note("getterArg");
    top.push(`function mk_ox${S}()${A} { return { get n() { ${mark}G${S}++; return 5; }, t: 'z' }; }`, `${ANY}const ox${S}${A} = mk_ox${S}();`);
  }
  if (objX !== null) pool.push(`ox${S}`);

  // ---- the callee
  const body = [`${ANY}let s${A} = typeof x;`];
  const reads = new Set();
  const nPieces = 1 + r.int(5);
  const pieces = [
    () => `s += mv${S};`,
    () => `s += ${exp}.k${S};`,
    () => `s += cfg${S}.f + cfg${S}.g;`,
    () => `s += tbl${S}[typeof x](x);`,
    () => `s += inst${S}.m(x);`,
    () => `s += String(x);`,
    () => `s += '' + x;`,
    () => `if (Object.is(x, -0)) s += 'neg';`,
    () => `if (typeof x === 'object' && x !== null) { s += x.n; }`,
    () => (hasHint ? ((reads.add("t"), reads.add("n")), `if (h) { s += h.t + h.n; }`) : `s += typeof x === 'number' ? x + 1 : 'q';`),
    () => (hasHint ? (reads.add("w"), reads.add("bytes"), `if (h && h.w) { s += h.bytes; }`) : `s += x === '' ? 'empty' : 'full';`),
    () => (hasHint ? (reads.add("n"), `if (h && Object.is(h.n, -0)) { s += 'hneg'; }`) : `s += 1 / x < 0 ? 'm' : 'p';`),
    () => (hasHint ? (reads.add("bytes"), `if (h && typeof x === 'string') { s += h.bytes; }`) : `s += String(x).length;`),
    () => `s += g${S}(x);`,
  ];
  const effects = [
    () => `if (${isK}) ${eff(`B${S}++;`)}`,
    () => `if (${isK}) ${eff(`L${S}.push(s);`)}`,
    () => `if (${isK}) { throw new Error('t' + s); }`,
    () => `if (${isK} && B${S} < 2) { B${S}++; ${mark}throw new Error('once' + s); }`,
    () => eff(`B${S}++;`),
    () => `if (${isK}) ${eff(`mv${S}++;`)}`,
    () => `if (${isK}) ${eff(`cfg${S}.f += 'w';`)}`,
    () => `if (typeof x === 'number' && x > 0) ${eff(`cfg${S}.g++;`)}`,
  ];
  for (let i = 0; i < nPieces; i++) body.push(r.pick(pieces)());
  if (r.chance(0.45)) body.splice(1 + r.int(body.length), 0, r.pick(effects)());
  top.push(`${RET}function g${S}(${ANY}v${A})${A} { ${r.chance(0.12) ? `if (v === '') ${eff(`B${S}++;`)} ` : ""}return typeof v + mv${S}; }`);

  const drawn = r.pick(["plain", "plain", "plain", "plain", "plain", "plain", "break", "return", "throw", "continue", "nested", "inner", "inner", "recursion", "generator", "generator", "await", "awaitAround"]);
  const shape = engineMode === "nested" ? "nested" : drawn;
  if (shape === "inner") {
    top.push(`${RET}function g2${S}(${ANY}v${A})${A} { ${r.chance(0.3) ? `if (v === ${K === "NaN" ? "''" : K}) ${eff(`mv${S}++;`)} ` : ""}return { a: typeof v + mv${S} }; }`);
    top.push(`function inner${S}(${ANY}v${A}) { ${ANY}const q${ts ? ": any" : ""} = []; ${ANY}const w${ts ? ": any" : ""} = [v, v, '', v]; for (let j = 0; j < w.length; j++) q[j] = ${std ? `new Memo(MODE, { seed: ${seed}, fields: [], memoable: true }).call(g2${S}, undefined, [w[j]])` : `g2${S}(w[j])`}; return q[0].a + q[1].a + q[3].a; }`);
    body.push(`s += inner${S}(x);`);
  }
  if (engineMode === "callee") body.push(`if (${isK}) ev${S}();`);
  const flavor = r.pick(["plain", "plain", "plain", "plain", "plain", "plain", "closurePure", "closureCounter", "nested", "holdsArg"]);
  let extra = "";
  if (flavor === "closurePure") {
    extra = ", c: () => 'k' + x";
  } else if (flavor === "closureCounter") {
    body.push(`let cnt = 0;`);
    extra = ", c: () => ++cnt";
    note("counterClosure");
  } else if (flavor === "nested") {
    extra = ", o: { q: 1 }";
  } else if (flavor === "holdsArg") {
    extra = ", r: x";
  }
  body.push(`return { v: s, n: ${r.pick([`mv${S}`, "x", "s.length", "1"])}${extra} };`);
  const params = hasHint ? `${ANY}x${A}, ${ANY}h${A}` : `${ANY}x${A}`;
  const callForm = shape === "recursion" ? "direct" : r.pick(["direct", "direct", "direct", "direct", "direct", "direct", "value", "method"]);
  if (shape === "recursion") body.splice(1, 0, `if (typeof x === 'number' && x > 0 && x < 4) { const d${A} = [x - 1, x - 1]; const q${ts ? ": any" : ""} = []; for (let j = 0; j < d.length; j++) q[j] = f${S}(d[j]${hasHint ? ", h" : ""}); s += q[0].v + q[1].v; }`);
  if (callForm === "method") {
    note("method");
    body.splice(1, 0, `s += this.base;`);
    top.push(`const recv${S}${A} = { base: 'r', m: function (${params}) {\n    ${body.join("\n    ")}\n  } };`);
  } else {
    top.push(`${bare || ts ? "" : "/** @returns {any} */\n"}function f${S}(${params})${A} {\n  ${body.join("\n  ")}\n}`);
  }

  // ---- the loop
  const len = r.pick([2, 3, 4, 6, 8, 8, 12, 20, 40]);
  const srcItems = [];
  const hintItems = [];
  const few = [r.pick(pool), r.pick(pool), r.pick(pool)].slice(0, 1 + r.int(3));
  const fewH = [r.pick(hints), r.pick(hints)].slice(0, 1 + r.int(2));
  for (let i = 0; i < len; i++) {
    srcItems.push(r.pick(r.chance(0.85) ? few : pool));
    hintItems.push(r.pick(r.chance(0.85) ? fewH : hints));
  }
  const changes = [
    () => `mv${S}++;`,
    () => `${exp}.k${S} = ${exp}.k${S} + 'E';`,
    () => `cfg${S}.f += 'F';`,
    () => `h0${S}.n = ${r.pick(["9", "-0", "0"])};`,
    () => `h0${S}.bytes++;`,
    () => `P${S}.prototype.m = function (v${A}) { return 'P2' + typeof v; };`,
    () => `tbl${S}.string = (v${A}) => 'S2' + v;`,
  ];
  if (callForm === "method") changes.push(() => `recv${S}.base += 'R';`);
  // a change between two iterations, made by a getter on an element the loop reads
  let items = srcItems;
  let at = "src[i]";
  if (r.chance(0.3) || engineMode === "mid") {
    const j = r.int(len);
    note("elementGetter");
    const change = engineMode === "mid" ? `ev${S}();` : r.pick(changes)();
    items = srcItems.map((v, i) => (i === j ? `{ get v() { ${std ? "D.e++; " : ""}${change} return ${v}; } }` : `{ v: ${v} }`));
    at = "src[i].v";
  }
  // the loop body itself writes: the pass must see it
  let inLoop = "";
  if (r.chance(0.1)) {
    note("loopWrite");
    inLoop = r.pick(changes)();
  }

  const useKind = r.pick(["read", "read", "read", "read", "read", "read", "read", "read", "read", "read", "read", "written", "compared", "set", "passed", "kept", "callField"]);
  // a generator or an await inside the loop lets code outside write between two calls: no stand-in memo there
  const memoable = inLoop === "" && useKind === "read" && flavor !== "closureCounter" && flavor !== "nested" && shape !== "generator" && shape !== "await";
  const J = r.int(len);
  const lim = shape === "break" || shape === "return" || shape === "throw" ? J : len;
  if (engine) {
    // text the compiler cannot fold; what it runs writes a module variable, a field of an argument or a prototype method
    const dyn = (s) => `process.argv.length > 99 ? 'zz' : '${s}'`;
    const kinds = [
      `const g${A} = new Function(${dyn("cb")}, 'cb()'); g(() => { ${mark}mv${S}++; });`,
      `const g${A} = new Function(${dyn("cb")}, 'cb()'); g(() => { ${mark}h0${S}.n++; });`,
      `const g${A} = new Function(${dyn("o")}, "o.m = function (v) { return 'E' + typeof v; }"); ${mark}g(P${S}.prototype);`,
    ];
    top.push(`function ev${S}() { ${r.pick(ts ? [kinds[0], kinds[1]] : kinds)} }`);
    if (engineMode === "linked") top.push(`if (process.argv.length > 99) ev${S}();`);
  }
  const fn = callForm === "method" ? `recv${S}.m` : `f${S}`;
  const args = hasHint ? `${at}, hs[i]` : at;
  let call = callForm === "value" ? `fv(${args})` : `${fn}(${args})`;
  const spec0 = `{ seed: ${seed}, fields: [], memoable: ${memoable} }`;
  if (shape === "nested") top.push(`${RET}function z${S}(${ANY}v${A})${A} { return { v: typeof v + mv${S}, n: 1 }; }`);
  if (std) {
    const target = callForm === "value" ? "fv" : fn;
    const recvArg = callForm === "method" ? `recv${S}` : "undefined";
    call = `M.call(${target}, ${recvArg}, [${args}])`;
  }
  const loopForm = r.pick(["for", "for", "while"]);
  const run = [];
  const kindOfRun = shape === "generator" ? "function*" : shape === "await" || shape === "awaitAround" ? "async function" : "function";
  run.push(`${kindOfRun} run${S}(${ANY}src${A}, ${ANY}hs${A}) {`);
  if (callForm === "value") run.push(`  const fv = ${fn};`);
  if (std) {
    const spec = `{ seed: ${seed}, fields: ${JSON.stringify([...reads])}, memoable: ${memoable} }`;
    run.push(mode === "acrossloops" ? `  const M = (GM${S} ||= new Memo(MODE, ${spec}));` : `  const M = new Memo(MODE, ${spec});`);
  }
  run.push(`  ${ANY}const out${ts ? ": any" : ""} = ${r.chance(0.5) ? "new Array(src.length)" : "[]"};`);
  const stmt = `out[i] = ${call};${inLoop === "" ? "" : ` ${inLoop}`}`;
  if (engineMode === "before") run.push(`  ev${S}();`);
  const pre = { break: `if (i === ${J}) break;`, return: `if (i === ${J}) return 'early' + i;`, throw: `if (i === ${J}) throw new Error('out' + i);` }[shape] ?? "";
  const post = shape === "generator" ? "if (i % 2 === 0) yield i;" : shape === "await" ? `if (i % 3 === ${J % 3}) await null;` : "";
  const body1 = `${pre} ${stmt} ${post}`.trim();
  if (shape === "awaitAround") run.push(`  await null;`);
  if (shape === "continue") {
    // the inner loop is left for the outer label
    run.push(`  outer: for (let k = 0; k < 2; k++) {`, `    for (let i = 0; i < src.length; i++) { ${stmt} if (i === ${J}) continue outer; }`, `  }`);
  } else if (shape === "nested") {
    run.push(`  const tot${ts ? ": any" : ""} = [];`, `  for (let k = 0; k < 3; k++) {`, `    ${std && mode !== "acrossloops" ? "M.e.length = 0;" : ""}`, `    tot[k] = ${std ? `new Memo(MODE, ${spec0}).call(z${S}, undefined, [hs[0]])` : `z${S}(hs[0])`};`, `    for (let i = 0; i < src.length; i++) { ${stmt} }`, `    ${r.chance(0.5) ? `mv${S}++;` : ""}`, `    ${engineMode === "nested" ? `ev${S}();` : ""}`, `  }`);
  } else if (loopForm === "for") run.push(`  for (let i = 0; i < src.length; i++) { ${body1} }`);
  else run.push(`  let i = 0;`, `  while (i < src.length) { ${body1} i++; }`);
  if (shape === "awaitAround") run.push(`  await null;`);
  run.push(`  ${ANY}const seen${ts ? ": any" : ""} = [];`);
  const readAll = `for (let j = 0; j < ${lim === len ? "out.length" : lim}; j++) { seen.push(show(out[j].v) + ',' + show(out[j].n)); }`;
  const last = `out[out.length - 1]`;
  if (shape === "break") run.push(`  ${readAll}`);
  else if (useKind === "written") run.push(`  out[0].v = 'W';`, `  ${readAll}`);
  else if (useKind === "compared") run.push(`  ${readAll}`, `  seen.push(String(out[0] === ${last}), String(Object.is(out[0], out[1])));`);
  else if (useKind === "set") run.push(`  ${readAll}`, `  ${ANY}const set = new Set${ts ? "<any>" : ""}();`, `  for (let j = 0; j < out.length; j++) set.add(out[j]);`, `  seen.push(String(set.size));`);
  else if (useKind === "passed") run.push(`  consume(out[0]);`, `  ${readAll}`);
  else if (useKind === "kept") run.push(`  ${readAll}`, `  KEPT.push(out);`);
  else if (useKind === "callField") {
    run.push(`  ${readAll}`);
    if (flavor === "closurePure" || flavor === "closureCounter") run.push(`  for (let j = 0; j < out.length; j++) seen.push(show(out[j].c()) + show(out[j].c()));`);
    else run.push(`  seen.push(show(${last}));`);
  } else {
    run.push(`  ${readAll}`);
    if (flavor === "closurePure") run.push(`  for (let j = 0; j < out.length; j++) seen.push(out[j].c());`);
    if (flavor === "closureCounter") run.push(`  seen.push(show(out[0].c()), show(${last}.c()));`);
    if (flavor === "holdsArg") run.push(`  seen.push(show(out[0].r), show(${last}.r));`);
    if (flavor === "nested") run.push(`  out[0].o.q = 3;`, `  seen.push(show(${last}.o.q));`);
  }
  if (shape === "nested") run.push(`  for (let k = 0; k < tot.length; k++) seen.push(tot[k].v);`);
  run.push(shape === "generator" ? `  yield seen.join(';');` : `  return seen.join(';');`, `}`);
  top.push(run.join("\n"));
  if (std && mode === "acrossloops") top.push(`let GM${S} = null;`);

  // ---- main: two runs with a change between them, then everything observable
  const isAsync = shape === "await" || shape === "awaitAround";
  const main = [`${isAsync ? "async " : ""}function main${S}() {`, `try {`];
  const mk = () => [`  ${ANY}const src${ts ? ": any" : ""} = [${items.join(", ")}];`, `  ${ANY}const hs${ts ? ": any" : ""} = [${hintItems.join(", ")}];`];
  for (let round = 0; round < 2; round++) {
    main.push(`  {`, ...mk().map((l) => "  " + l));
    const say = `console.log('${seed} r${round} ' + `;
    const fail = `catch (e${A}) { console.log('${seed} r${round} threw ' + e.message); }`;
    if (shape === "generator") {
      // resumed step by step with a write from outside between steps, and sometimes dropped half way
      const drop = r.chance(0.4) ? 1 + r.int(3) : 1000;
      main.push(`    try { const it = run${S}(src, hs); let steps = 0; let last${A} = ''; for (;;) { const step${A} = it.next(); if (step.done) break; last = step.value; if (++steps === ${drop}) break; ${r.chance(0.7) ? r.pick(changes)() : ""} } ${say}steps + ' ' + last); } ${fail}`);
    } else if (shape === "await") {
      main.push(`    try { const p = run${S}(src, hs); ${r.chance(0.7) ? `await null; ${r.pick(changes)()}` : ""} ${say}(await p)); } ${fail}`);
    } else {
      main.push(`    try { ${say}(${isAsync ? "await " : ""}run${S}(src, hs))); } ${fail}`);
    }
    main.push(`  }`);
    if (round === 0 && r.chance(0.5)) main.push(`  ${r.pick(changes)()}`);
    if (round === 0 && engineMode === "between") main.push(`  ev${S}();`);
  }
  main.push(`  console.log('${seed} eff ' + B${S} + ' ' + G${S} + ' ' + V${S} + ' ' + mv${S} + ' ' + cfg${S}.g + ' ' + cfg${S}.f + ' ' + L${S}.join('|'));`);
  main.push(`} catch (e${A}) { console.log('${seed} case threw ' + e.message); }`, `}`);
  main.push(`if (WHICH === 0 || WHICH === ${seed + 1}) CHAIN = CHAIN.then(main${S});`);
  top.push(main.join("\n"));
  tags.add(`shape:${shape}`);
  if (engine) tags.add(`engine:${engineMode}`);
  tags.add(`use:${useKind}`);
  tags.add(`call:${callForm}`);
  tags.add(`ret:${flavor}`);
  tags.add(`hint:${hintKind}`);
  return { code: `// ---- seed ${seed}\n${top.join("\n")}`, tags: [...tags] };
}

function preamble(ts, mode) {
  const A = ts ? ": any" : "";
  const lines = [
    `function show(${ts ? "v: any" : "/** @type {any} */ v"})${ts ? ": string" : ""} {`,
    `  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);`,
    `  if (typeof v === 'string') return JSON.stringify(v);`,
    `  if (typeof v === 'function') return 'fn';`,
    `  if (v === null || v === undefined || typeof v === 'boolean') return String(v);`,
    `  let s = '{';`,
    `  for (const k of Object.keys(v)) s += k + ':' + show(v[k]) + ',';`,
    `  return s + '}';`,
    `}`,
    `function consume(${ts ? "o: any" : "/** @type {any} */ o"}) { o.v = 'C' + o.v; }`,
    `const KEPT${ts ? ": any" : ""} = [];`,
    `let CHAIN${ts ? ": any" : ""} = Promise.resolve();`,
    // argv[2] picks one case (its seed + 1), so that each runs in a process of its own; none runs them all
    `const WHICH = Number(process.argv[2] || 0);`,
  ];
  if (mode !== null) {
    // the stand-in memo (runs on Node only)
    lines.push(`
const D = { e: 0 };
const PROXIES = new WeakSet();
const MODE = ${JSON.stringify(mode)};
const hit = new Set();
const HIT = (s) => { if (!hit.has(s)) { hit.add(s); process.stderr.write('HIT ' + s + '\\n'); } };
class Memo {
  constructor(mode, spec) { this.mode = mode; this.spec = spec; this.e = []; this.seen = D.e; }
  keyOf(v) {
    const m = this.mode;
    if (typeof v === 'number') { if (v !== v) return null; return 'n' + (m !== 'negzero' && Object.is(v, -0) ? '-0' : String(v)); }
    if (typeof v === 'string') return 's' + JSON.stringify(v);
    if (v === null || v === undefined || typeof v === 'boolean') return String(v);
    if (typeof v !== 'object') return null;
    const names = m === 'missfield' ? this.spec.fields.slice(0, 1) : this.spec.fields;
    if (names.length === 0) return null;
    let k = 'o';
    for (const f of names) {
      let x;
      if (m === 'getterkey') x = v[f];
      else {
        if (PROXIES.has(v)) return null;
        const d = Object.getOwnPropertyDescriptor(v, f);
        if (d === undefined || d.get !== undefined) return null;
        x = d.value;
      }
      const s = this.keyOf(x);
      if (s === null || typeof x === 'object' && x !== null) return null;
      k += ',' + f + '=' + s;
    }
    return k;
  }
  call(f, recv, args) {
    if (!this.spec.memoable && this.mode !== 'noescape') return Reflect.apply(f, recv, args);
    const keeps = this.mode === 'nopurity' || this.mode === 'noflush';
    if (!keeps && this.seen !== D.e) this.e.length = 0;
    this.seen = D.e;
    let key = '';
    for (const a of args) { const k = this.keyOf(a); if (k === null) { key = null; break; } key += k + ' '; }
    if (key !== null) for (const e of this.e) if (e.key === key && e.f === f && e.recv === recv) { HIT(this.spec.seed); return e.val; }
    const before = D.e;
    const val = Reflect.apply(f, recv, args);
    const dirty = D.e !== before;
    if (dirty && !keeps) { this.e.length = 0; this.seen = D.e; }
    // a result with an object in a field is never stored: the object can be written through either copy
    const holds = typeof val === 'object' && val !== null && Object.values(val).some((o) => typeof o === 'object' && o !== null);
    if (key !== null && (!dirty || this.mode === 'nopurity') && (!holds || this.mode === 'noescape')) { this.e.push({ key, f, recv, val }); if (this.e.length > 4) this.e.shift(); }
    return val;
  }
}`);
  }
  return lines.join("\n");
}

export function genProgram(seeds, { ts = false, mode = null } = {}) {
  const cases = seeds.map((s) => genCase(s, ts, mode));
  const head = "'use strict';\n";
  return { code: `${head}${preamble(ts, mode)}\n${cases.map((c) => c.code).join("\n")}\n`, tags: cases.map((c) => c.tags) };
}

// TypeScript with `any` values mostly needs the engine and is refused; a few cases keep it drawn
export const usesTs = (seed) => seed < SHAPES_FROM && seed % 20 === 3;
export const usesEngine = (seed) => seed < SHAPES_FROM && seed % 5 === 1;
