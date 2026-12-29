// Cases from seed 10000 on: the shapes of the later openings of the pass. An argument that is a class instance with a property table, a read of a
// value's `constructor`, and bytes values between equal primitive calls. No stand-in: these are compared with Node and with the pass off only.

export function genShape(seed, r) {
  const S = `_${seed}`;
  const top = [];
  const tags = new Set();
  const note = (t) => tags.add(t);
  const ANY = "/** @type {any} */ ";
  const kind = ["inst", "ctor", "bytes", "fnval", "asuintn", "freshbuf"][seed % 6];
  note(`new:${kind}`);
  top.push(`let B${S} = 0; let G${S} = 0; let mv${S} = 1;`);

  const changes = [() => `mv${S}++;`];
  let pool;
  let hints = null;
  let restore = "";
  const tried = (code) => `try { ${code} } catch (e) { B${S}++; }`;
  const body = [];

  if (kind === "inst") {
    const sub = r.chance(0.08);
    top.push(`class C${S} { constructor(t, n, w, bytes) { this.t = t; this.n = n; this.w = w; this.bytes = bytes; } }`);
    let cls = `C${S}`;
    if (sub) {
      note("inst:subclass");
      top.push(`class D${S} extends C${S} {}`);
    }
    const F = r.pick(["1", "-0", "0", "'x'"]);
    const make = [`new ${cls}('a', ${F}, false, 1)`, `new ${cls}('a', ${F}, false, 1)`, `new ${sub ? `D${S}` : cls}(${r.pick(["'a'", "'b'"])}, ${r.pick([F, "3"])}, ${r.chance(0.5)}, 4)`];
    make.forEach((m, i) => top.push(`${ANY}const h${i}${S} = ${m};`));
    const setup = [];
    for (let i = 0; i < 3; i++) {
      const h = `h${i}${S}`;
      if (r.chance(0.85)) {
        note("inst:table");
        setup.push(`${h}.extra${i} = ${i};`);
      }
      const op = r.pick(["none", "none", "none", "deleteReadd", "getter", "nonwritable", "nonenum", "frozen", "protoGetter"]);
      if (op === "none") continue;
      note(`inst:${op}`);
      if (op === "deleteReadd") setup.push(tried(`delete ${h}.n; ${h}.n = ${F};`));
      if (op === "getter") setup.push(tried(`Object.defineProperty(${h}, 'n', { get() { G${S}++; return ${r.chance(0.5) ? F : `G${S}`}; }, configurable: true, enumerable: true });`));
      if (op === "nonwritable") setup.push(tried(`Object.defineProperty(${h}, 'n', { writable: false });`));
      if (op === "nonenum") setup.push(tried(`Object.defineProperty(${h}, 'n', { enumerable: false });`));
      if (op === "frozen") setup.push(tried(`Object.freeze(${h});`));
      if (op === "protoGetter") setup.push(tried(`Object.defineProperty(C${S}.prototype, 'n', { get() { G${S}++; return 9; }, set(v) { B${S}++; }, configurable: true });`));
    }
    top.push(`function setup${S}() { ${setup.join(" ")} }`);
    const h = () => `h${r.pick([0, 0, 0, 1, 2])}${S}`;
    const between = [
      ["set", () => `${h()}.n = ${r.pick(["5", "-0", "0"])};`],
      ["inc", () => `${h()}.bytes++;`],
      ["delete", () => `delete ${h()}.n;`],
      ["readd", () => { const o = h(); return `delete ${o}.n; ${o}.n = 7;`; }],
      ["laterGetter", () => `Object.defineProperty(${h()}, 'n', { get() { G${S}++; return 3; }, configurable: true });`],
      ["laterHidden", () => `Object.defineProperty(${h()}, 'n', { value: 4, writable: false, enumerable: false, configurable: true });`],
      ["lateKey", () => `${h()}.late = 1;`],
      ["laterProtoGetter", () => { const o = h(); return `delete ${o}.bytes; Object.defineProperty(C${S}.prototype, 'bytes', { get() { G${S}++; return 8; }, configurable: true });`; }],
    ];
    for (const [name, c] of between) changes.push(() => { note(`inst:between:${name}`); return tried(c()); });
    pool = [r.pick(["''", "'1'", "1"]), r.pick(["-1", "true", "'ab'"])];
    hints = [`h0${S}`, `h1${S}`, `h0${S}`, `h1${S}`, `h2${S}`].slice(0, 2 + r.int(4));
    body.push(`let s = typeof x + h.t;`, `s += h.n;`, `if (h.w) { s += h.bytes; }`, `if (x === '') { s += h.bytes; }`, `if (Object.is(h.n, -0)) { s += 'neg'; }`);
  } else if (kind === "ctor") {
    top.push(`class K${S} { constructor() { this.a = 1; } }`);
    top.push(`${ANY}const plain${S} = { a: 1 };`, `${ANY}const own${S} = { constructor: ${r.pick(["'x'", "Object", "1", "undefined"])} };`);
    top.push(`${ANY}const nul${S} = Object.create(null);`, `function mk${S}() { return { get toJSON() { G${S}++; return undefined; } }; }`, `${ANY}const tj${S} = mk${S}();`);
    const table = [`a: plain${S}`, `b: own${S}`, `c: nul${S}`, `d: tj${S}`, `g: [1]`, `j: 'str'`, `k: 5`, `l: true`];
    const extra = r.pick([[], [`e: new Date(0)`], [`f: new Map()`], [`h: Buffer.from('ab')`], [`i: new K${S}()`]]);
    for (const x of extra) note(`ctor:${{ e: "Date", f: "Map", h: "Buffer", i: "instance" }[x[0]]}`);
    top.push(`${ANY}const vals${S} = { ${[...table, ...extra].join(", ")} };`);
    const keys = [...table, ...extra].map((t) => `'${t[0]}'`);
    pool = [r.pick(keys), r.pick(keys), r.pick(["'a'", "'b'", ...extra.map((t) => `'${t[0]}'`)])];
    const onArg = r.chance(0.2);
    if (onArg) {
      note("ctor:onArgument");
      body.push(`let s = typeof x;`, `if (x !== null && x !== undefined) { s += x.constructor === Object ? 'O' : 'o'; s += x.constructor === String ? 'S' : 's'; }`);
      pool = ["''", "'ab'", "1", "true", "null", `plain${S}`, `own${S}`];
    } else {
      body.push(`const v = vals${S}[x];`, `let s = typeof v;`, `if (v !== null && typeof v === 'object') {`, `  s += v.constructor === Object ? 'O' : 'n';`, `  s += v.constructor === Array ? 'A' : '';`);
      if (extra.length && extra[0].startsWith("h")) body.push(`  s += v.constructor === Buffer ? 'B' : '';`);
      if (r.chance(0.5)) {
        note("ctor:toJSON");
        body.push(`  s += typeof v.toJSON;`);
      }
      body.push(`}`);
    }
    const between = [
      ["ownSet", () => `plain${S}.constructor = ${r.pick(["1", "Array", "Object"])};`],
      ["ownDelete", () => `delete own${S}.constructor;`],
      ["ownGetter", () => `Object.defineProperty(plain${S}, 'constructor', { get() { G${S}++; return Object; }, configurable: true });`],
      ["tableSet", () => `vals${S}.a = own${S};`],
    ];
    for (const [name, c] of between) changes.push(() => { note(`ctor:between:${name}`); return tried(c()); });
  } else if (kind === "fnval") {
    // the callee calls a function value that another call returned
    top.push(`${ANY}const tbl${S} = { tab: (v) => 't' + typeof v };`);
    top.push(`/** @returns {any} */\nfunction encoderFor${S}(/** @type {any} */ type) {
  if (type === 'pure') return (v) => 'p' + v;
  if (type === 'reads') return (v) => 'r' + v + mv${S};
  if (type === 'count') return (v) => { B${S}++; return 'c' + v; };
  if (type === 'some') return (v) => { if (v === '') { mv${S}++; } return 's' + v + mv${S}; };
  if (type === 'throws') return (v) => { if (v === '') { throw new Error('enc' + mv${S}); } return 'h' + v; };
  if (type === 'captured') { let n = 0; return (v) => 'n' + v + ++n; }
  if (type === 'nest') return (v) => encoderFor${S}('reads')(v);
  return tbl${S}.tab;
}`);
    const types = [r.pick(["'pure'", "'reads'"]), r.pick(["'pure'", "'count'", "'some'", "'throws'", "'captured'", "'nest'", "'tab'"])];
    for (const x of types) note(`fnval:${x.slice(1, -1)}`);
    hints = types;
    pool = [r.pick(["''", "'a'", "1"]), r.pick(["-1", "true", "'ab'", "null"])];
    body.push(r.chance(0.5) ? `let s = encoderFor${S}(h)(x);` : `const enc = encoderFor${S}(h); let s = enc(x);`);
    if (r.chance(0.3)) body.push(`s += encoderFor${S}('pure')(x);`);
    changes.push(() => `tbl${S}.tab = (v) => 'T' + typeof v;`);
  } else if (kind === "asuintn") {
    top.push(`function mk${S}() { return { valueOf() { G${S}++; return 3n; } }; }`, `${ANY}const big${S} = mk${S}();`);
    const values = ["1n", "-1n", "300n", "'5'", "'-5'", "true", "''", "5", "null", "'abc'", `big${S}`];
    pool = [r.pick(["1n", "-1n", "'5'", "300n"]), r.pick(["true", "''", "'-5'"]), r.pick(values)];
    for (const x of pool) if (x === `big${S}`) note("asuintn:valueOf");
    const fn = r.pick(["asUintN", "asUintN", "asIntN"]);
    const w = r.pick([8, 64]);
    note(`asuintn:${fn}`);
    body.push(`let s = typeof x;`);
    if (r.chance(0.6)) {
      note("asuintn:caught");
      body.push(`try { s += String(BigInt.${fn}(${w}, x)); } catch (e) { s += 'E'; }`);
    } else body.push(`s += String(BigInt.${fn}(${w}, x));`);
  } else if (kind === "freshbuf") {
    top.push(`${ANY}const mbuf${S} = Buffer.from('mn');`);
    pool = [r.pick(["''", "'ab'", "'q'"]), r.pick(["1", "97", "'ab'", "true"])];
    const make = r.pick([`Buffer.from(String(x))`, `Buffer.alloc(4)`, `Buffer.from(String(x), 'utf8')`, `new Uint8Array(3)`]);
    body.push(`const b = ${make};`, `if (b.length > 0) { b[0] = b[0] + 1; }`, `let s = typeof x + b.length + ':' + b[0];`);
    if (r.chance(0.3)) {
      note("freshbuf:numberWrite");
      body.push(`if (typeof x === 'number') { const w = Buffer.alloc(4); w.writeUInt32LE(x, 0); s += w[0]; }`);
    }
    if (r.chance(0.4)) {
      note("freshbuf:moduleBytes");
      body.push(`s += mbuf${S}[0];`);
      changes.push(() => { note("freshbuf:moduleBytesWritten"); return `mbuf${S}[0]++;`; });
    }
    if (r.chance(0.2)) {
      note("freshbuf:returned");
      body.push(`return { v: s + b.length, n: b };`);
    }
  } else {
    top.push(`${ANY}const buf${S} = Buffer.from('ab');`, `${ANY}const u8${S} = new Uint8Array([97, 98]);`);
    const prim = [r.pick(["'ab'", "''", "1", "'97'"]), r.pick(["'ab'", "-1", "97", "'a'"])];
    pool = [...prim, ...prim, r.pick([`buf${S}`, `u8${S}`, `buf${S}`]), r.pick([`u8${S}`, `Buffer.from('ab')`, `new Uint8Array([1])`])];
    body.push(`let s = typeof x;`, `if (typeof x === 'object' && x !== null) { s += 'len' + x.length + ':' + x[0]; } else { s += x; }`);
    if (r.chance(0.4)) body.push(`s += String(x);`);
    changes.push(() => { note("bytes:mutated"); return `buf${S}[0]++;`; }, () => { note("bytes:mutated"); return `u8${S}[0]++;`; });
  }
  body.push(`return { v: s, n: mv${S} };`);
  const params = hints ? `/** @type {any} */ x, /** @type {any} */ h` : `/** @type {any} */ x`;
  top.push(`/** @returns {any} */\nfunction f${S}(${params}) {\n  ${body.join("\n  ")}\n}`);

  const len = r.pick([4, 6, 8, 12, 20]);
  const few = [r.pick(pool), r.pick(pool), r.pick(pool)].slice(0, 1 + r.int(3));
  const fewH = hints ? [r.pick(hints), r.pick(hints)] : null;
  const src = Array.from({ length: len }, () => r.pick(r.chance(0.8) ? few : pool));
  const hs = hints ? Array.from({ length: len }, () => r.pick(r.chance(0.8) ? fewH : hints)) : null;
  let items = src;
  let at = "src[i]";
  if (r.chance(0.3)) {
    note("elementGetter");
    const j = r.int(len);
    const change = r.pick(changes)();
    items = src.map((v, i) => (i === j ? `{ get v() { ${change} return ${v}; } }` : `{ v: ${v} }`));
    at = "src[i].v";
  }
  top.push(
    [`function run${S}(/** @type {any} */ src, /** @type {any} */ hs) {`, `  ${ANY}const out = [];`,
      `  for (let i = 0; i < src.length; i++) { out[i] = f${S}(${at}${hints ? ", hs[i]" : ""}); }`,
      `  ${ANY}const seen = [];`, `  for (let j = 0; j < out.length; j++) { seen.push(out[j].v + ',' + out[j].n); }`, `  return seen.join(';');`, `}`].join("\n"),
  );
  const main = [`function main${S}() {`, `try {`];
  if (kind === "inst") main.push(`  setup${S}();`);
  for (let round = 0; round < 3; round++) {
    main.push(`  { ${ANY}const src = [${items.join(", ")}]; ${ANY}const hs = [${hs ? hs.join(", ") : ""}];`,
      `    try { console.log('${seed} r${round} ' + run${S}(src, hs)); } catch (e) { console.log('${seed} r${round} threw ' + e.message); } }`);
    if (round < 2 && r.chance(0.6)) main.push(`  ${r.pick(changes)()}`);
  }
  if (restore) main.push(`  ${restore}`);
  main.push(`  console.log('${seed} eff ' + B${S} + ' ' + G${S} + ' ' + mv${S});`, `} catch (e) { console.log('${seed} case threw ' + e.message); }`, `}`);
  main.push(`if (WHICH === 0 || WHICH === ${seed + 1}) CHAIN = CHAIN.then(main${S});`);
  top.push(main.join("\n"));
  return { code: `// ---- seed ${seed}\n${top.join("\n")}`, tags: [...tags] };
}
