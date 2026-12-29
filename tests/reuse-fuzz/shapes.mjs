// Cases from seed 10000 on: the shapes of the later openings of the pass. An argument that is a class instance with a property table, a read of a
// value's `constructor`, and bytes values between equal primitive calls. No stand-in: these are compared with Node and with the pass off only.

export function genShape(seed, r) {
  const S = `_${seed}`;
  const top = [];
  const tags = new Set();
  const note = (t) => tags.add(t);
  const ANY = "/** @type {any} */ ";
  const kind = ["inst", "ctor", "bytes", "fnval", "asuintn", "freshbuf", "optfield", "rows", "fromdyn", "byval", "stateclo", "nul", "progfn", "anew"][seed % 14];
  note(`new:${kind}`);
  top.push(`let B${S} = 0; let G${S} = 0; let mv${S} = 1;`);

  const changes = [() => `mv${S}++;`];
  let pool;
  let hints = null;
  let restore = "";
  // the newer kinds: what the caller does with each result, and whether a change also sits in the loop between two calls
  let after = "";
  let seenExpr = "out[j].v + ',' + out[j].n";
  let few = null;
  top.push(
    `/** @returns {any} */\nfunction box${S}(/** @type {any} */ v) { return v; }`,
    `function put${S}(/** @type {any} */ o, /** @type {any} */ k, /** @type {any} */ v) { o[k] = v; }`,
    `function bump${S}(/** @type {any} */ b) { b[0] = b[0] + 1; }`,
  );
  // three ways to remove a field, one per program: a refused way shows in its own tag
  const delForm = ["dot", "key", "reflect"][Math.floor(seed / 12) % 3];
  const delBody = { dot: null, key: "delete o[k];", reflect: "Reflect.deleteProperty(o, k);" }[delForm];
  const delNames = new Set();
  const del = (o, name) => {
    note(`del:${delForm}`);
    if (delForm !== "dot") return `del${S}(${o}, '${name}');`;
    delNames.add(name);
    return `del_${name}${S}(${o});`;
  };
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
    make.forEach((m, i) => top.push(`${ANY}const h${i}${S} = box${S}(${m});`));
    const setup = [];
    for (let i = 0; i < 3; i++) {
      const h = `h${i}${S}`;
      if (r.chance(0.85)) {
        note("inst:table");
        setup.push(`put${S}(${h}, 'extra${i}', ${i});`);
      }
      const op = r.pick(["none", "none", "none", "deleteReadd", "getter", "nonwritable", "nonenum", "frozen", "protoGetter"]);
      if (op === "none") continue;
      note(`inst:${op}`);
      if (op === "deleteReadd") setup.push(tried(`${del(h, 'n')} put${S}(${h}, 'n', ${F});`));
      if (op === "getter") setup.push(tried(`Object.defineProperty(${h}, 'n', { get() { G${S}++; return ${r.chance(0.5) ? F : `G${S}`}; }, configurable: true, enumerable: true });`));
      if (op === "nonwritable") setup.push(tried(`Object.defineProperty(${h}, 'n', { writable: false });`));
      if (op === "nonenum") setup.push(tried(`Object.defineProperty(${h}, 'n', { enumerable: false });`));
      if (op === "frozen") setup.push(tried(`Object.freeze(${h});`));
      if (op === "protoGetter") setup.push(tried(`Object.defineProperty(C${S}.prototype, 'n', { get() { G${S}++; return 9; }, set(v) { B${S}++; }, configurable: true });`));
    }
    top.push(`function setup${S}() { ${setup.join(" ")} }`);
    const h = () => `h${r.pick([0, 0, 0, 1, 2])}${S}`;
    const between = [
      ["set", () => `put${S}(${h()}, 'n', ${r.pick(["5", "-0", "0"])});`],
      ["inc", () => { const o = h(); return `put${S}(${o}, 'bytes', ${o}.bytes + 1);`; }],
      ["delete", () => del(h(), "n")],
      ["readd", () => { const o = h(); return `${del(o, "n")} put${S}(${o}, 'n', 7);`; }],
      ["laterGetter", () => `Object.defineProperty(${h()}, 'n', { get() { G${S}++; return 3; }, configurable: true });`],
      ["laterHidden", () => `Object.defineProperty(${h()}, 'n', { value: 4, writable: false, enumerable: false, configurable: true });`],
      ["lateKey", () => `put${S}(${h()}, 'late', 1);`],
      ["laterProtoGetter", () => { const o = h(); return `${del(o, "bytes")} Object.defineProperty(C${S}.prototype, 'bytes', { get() { G${S}++; return 8; }, configurable: true });`; }],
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
      ["ownSet", () => `put${S}(plain${S}, 'constructor', ${r.pick(["1", "Array", "Object"])});`],
      ["ownDelete", () => del(`own${S}`, "constructor")],
      ["ownGetter", () => `Object.defineProperty(plain${S}, 'constructor', { get() { G${S}++; return Object; }, configurable: true });`],
      ["tableSet", () => `put${S}(vals${S}, 'a', own${S});`],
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
    changes.push(() => `put${S}(tbl${S}, 'tab', (v) => 'T' + typeof v);`);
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
    top.push(`${ANY}const mbuf${S} = box${S}(Buffer.from('mn'));`);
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
      changes.push(() => { note("freshbuf:moduleBytesWritten"); return `bump${S}(mbuf${S});`; });
    }
    if (r.chance(0.2)) {
      note("freshbuf:returned");
      seenExpr = "out[j].v + ',' + out[j].n.length + ':' + out[j].n[0]";
      body.push(`return { v: s + b.length, n: b };`);
    }
  } else if (kind === "optfield") {
    // a key field that delete could remove: deleted, set again, set to undefined, shadowed by an own key
    const F = r.pick(["1", "0", "-0", "'x'", "undefined"]);
    top.push(`class O${S} { constructor(t, n) { this.t = t; this.n = n; } }`);
    for (let i = 0; i < 3; i++) {
      top.push(`${ANY}const h${i}${S} = box${S}(new O${S}('a', ${i < 2 ? F : r.pick([F, "2", "undefined"])}));`);
    }
    const setup = [];
    for (let i = 0; i < 3; i++) if (r.chance(0.7)) setup.push(`put${S}(h${i}${S}, 'extra${i}', ${i});`);
    if (r.chance(0.25)) {
      note("optfield:startDeleted");
      setup.push(tried(del(`h0${S}`, "n")), tried(del(`h1${S}`, "n")));
    }
    top.push(`function setup${S}() { ${setup.join(" ")} }`);
    const h = () => `h${r.pick([0, 0, 1, 1, 2])}${S}`;
    const between = [
      ["delete", () => del(h(), "n")],
      ["deleteSet", () => { const o = h(); return `${del(o, "n")} put${S}(${o}, 'n', ${r.pick([F, "5"])});`; }],
      ["setUndefined", () => `put${S}(${h()}, 'n', undefined);`],
      ["setBack", () => `put${S}(${h()}, 'n', ${F});`],
      ["set", () => `put${S}(${h()}, 'n', ${r.pick(["5", "-0", "0", "'y'"])});`],
      ["shadow", () => { const o = h(); return `${del(o, "n")} Object.defineProperty(${o}, 'n', { value: ${r.pick([F, "6"])}, writable: true, enumerable: ${r.chance(0.5)}, configurable: true });`; }],
      ["shadowGetter", () => { const o = h(); return `${del(o, "n")} Object.defineProperty(${o}, 'n', { get() { G${S}++; return 4; }, configurable: true });`; }],
    ];
    for (const [name, c] of between) changes.push(() => { note(`optfield:between:${name}`); return tried(c()); });
    hints = [`h0${S}`, `h1${S}`, `h0${S}`, `h1${S}`, `h2${S}`].slice(0, 2 + r.int(4));
    pool = [r.pick(["''", "'1'", "1"]), r.pick(["-1", "true", "'ab'"])];
    body.push(`let s = typeof x + h.t;`, `s += typeof h.n;`, `s += h.n;`, `if (Object.is(h.n, -0)) { s += 'neg'; }`);
    if (r.chance(0.2)) {
      note("optfield:in");
      body.push(`s += 'n' in h;`);
    }
  } else if (kind === "rows") {
    // the remembered member row: several classes alternating at one site, some with the name in another place or not a plain field
    const names = ["a", "b", "c", "d", "e"].slice(0, 1 + r.int(5));
    const nc = 2 + r.int(4);
    note(`rows:pairs:${nc * names.length > 8 ? "over8" : "upTo8"}`);
    for (let k = 0; k < nc; k++) {
      const order = names.slice(k % names.length).concat(names.slice(0, k % names.length));
      const odd = k > 1 ? r.pick(["none", "getter", "method", "missing"]) : "none";
      if (odd !== "none") note(`rows:${odd}`);
      const own = odd === "none" ? order : order.slice(1);
      const pad = Array.from({ length: r.pick([0, 0, 12]) }, (_, j) => `this.p${j} = ${j};`).join(" ");
      const member = odd === "getter" ? ` get ${order[0]}() { G${S}++; return ${k}; }` : odd === "method" ? ` ${order[0]}() { return ${k}; }` : "";
      top.push(`class R${k}${S} { constructor() { ${pad} ${own.map((n) => `this.${n} = '${n}${k}';`).join(" ")} }${member} }`);
      top.push(`${ANY}const i${k}${S} = box${S}(new R${k}${S}());`);
    }
    top.push(`${ANY}const j0${S} = box${S}(new R0${S}());`);
    const all = [...Array.from({ length: nc }, (_, k) => `i${k}${S}`), `j0${S}`];
    const setup = all.filter(() => r.chance(0.7)).map((o, i) => `put${S}(${o}, 'extra${i}', ${i});`);
    top.push(`function setup${S}() { ${setup.join(" ")} }`);
    const h = () => r.pick([`i0${S}`, `i1${S}`, `j0${S}`, `i0${S}`, r.pick(all)]);
    const n = () => r.pick(names);
    const between = [
      ["ownKey", () => `put${S}(${h()}, 'late', 1);`],
      ["set", () => `put${S}(${h()}, '${n()}', 'w');`],
      ["delete", () => del(h(), n())],
      ["shadow", () => { const o = h(); const k = n(); return `${del(o, k)} put${S}(${o}, '${k}', 'z');`; }],
      ["ownGetter", () => `Object.defineProperty(${h()}, '${n()}', { get() { G${S}++; return 'g'; }, configurable: true });`],
    ];
    for (const [name, c] of between) changes.push(() => { note(`rows:between:${name}`); return tried(c()); });
    hints = r.chance(0.5) ? [`i0${S}`, `i1${S}`, `j0${S}`] : all;
    pool = [r.pick(["''", "'1'", "1"]), r.pick(["-1", "true", "'ab'"])];
    body.push(`let s = typeof x;`, ...names.map((k) => `s += typeof h.${k} === 'function' ? 'fn' : h.${k};`));
  } else if (kind === "fromdyn") {
    // Buffer.from over an untyped value: the source changes between two equal calls, or the caller writes the returned buffer
    top.push(`${ANY}const arr${S} = box${S}([1, 2, 3]);`, `${ANY}const bufs${S} = box${S}(Buffer.from('cd'));`, `${ANY}const u8s${S} = box${S}(new Uint8Array([3, 4]));`);
    top.push(`${ANY}const obj${S} = box${S}({ s: 'xy', a: arr${S} });`);
    top.push(`${ANY}const srcs${S} = box${S}({ a: arr${S}, b: bufs${S}, c: u8s${S}, d: 'xy', e: obj${S}.a });`);
    const source = r.pick(["table", "table", "argument", "string"]);
    note(`fromdyn:${source}`);
    const written = r.chance(0.5);
    if (written) note("fromdyn:callerWrites");
    if (source === "table") {
      pool = [r.pick(["'a'", "'b'", "'c'"]), r.pick(["'a'", "'b'", "'c'", "'d'", "'e'"])];
      body.push(`const v = srcs${S}[x];`, `const b = Buffer.from(v);`);
    } else if (source === "argument") {
      pool = [`arr${S}`, "'ab'", `[5, 6]`, `arr${S}`];
      body.push(`const b = Buffer.from(x);`);
    } else {
      pool = ["'ab'", "''", "'q'", "'6364'"];
      body.push(r.chance(0.5) ? `const b = Buffer.from(x);` : `const b = Buffer.from(x, ${r.pick(["'utf8'", "'hex'", "'base64'"])});`);
    }
    body.push(`let s = typeof x + b.length + ':' + b[0] + ':' + b[1];`);
    if (written) {
      after = `if (out[0].b.length > 0) { out[0].b[0] = 122; }`;
      seenExpr = "out[j].v + ',' + out[j].b[0]";
      body.push(`return { v: s, n: mv${S}, b: b };`);
    }
    for (const [name, c] of [["arr", `bump${S}(arr${S});`], ["arrPush", `put${S}(arr${S}, arr${S}.length, 9);`], ["buf", `bump${S}(bufs${S});`], ["u8", `bump${S}(u8s${S});`], ["tableSet", `put${S}(srcs${S}, 'a', [7]);`]]) {
      // a source the program never reads would prove nothing: the change is drawn only where it can be looked up
      if (source === "string" || (source === "argument" && name !== "arr" && name !== "arrPush")) continue;
      changes.push(() => { note(`fromdyn:between:${name}`); return c; });
    }
  } else if (kind === "byval") {
    // an impure function made outside the callee and called by value: only the door at the call says so
    const form = r.pick(["direct", "table", "param"]);
    note(`byval:${form}`);
    top.push(`${ANY}const next${S} = () => ++B${S};`);
    top.push(`${ANY}const tab${S} = box${S}({ pure: (v) => v + '.', noisy: (v) => { G${S}++; return v + '!' + G${S}; } });`);
    const loud = r.pick(["'q'", "''", "7"]);
    const quiet = [r.pick(["'a'", "1", "true"]), r.pick(["'b'", "null", "-1"])];
    pool = [...quiet, loud];
    few = [quiet[0], loud, loud];
    if (form === "direct") body.push(`let s = typeof x;`, `if (x === ${loud}) { s += next${S}(); } else { s += x; }`);
    else if (form === "table") body.push(`const k = x === ${loud} ? 'noisy' : 'pure';`, `let s = tab${S}[k](x);`);
    else {
      top.push(`/** @returns {any} */\nfunction call${S}(/** @type {any} */ g, /** @type {any} */ v) { return g(v); }`);
      body.push(`let s = call${S}(x === ${loud} ? tab${S}.noisy : tab${S}.pure, x);`);
    }
  } else if (kind === "stateclo") {
    // a result that holds a closure with state, called indirectly: it must be built anew each time
    const form = r.pick(["call", "variable", "pureTwin"]);
    note(`stateclo:${form}`);
    pool = [r.pick(["'c'", "1", "''"]), r.pick(["'d'", "-1", "true"])];
    body.push(`let s = typeof x + x;`);
    if (form === "pureTwin") body.push(`return { v: s, n: mv${S}, next: () => s + '?' };`);
    else body.push(`let n = 0;`, `return { v: s, n: mv${S}, next: () => ++n };`);
    seenExpr = form === "variable" ? "out[j].v + ',' + (0, out[j].next)() + ',' + (0, out[0].next)()" : "out[j].v + ',' + out[j].next.call(null) + ',' + out[0].next.call(null)";
  } else if (kind === "progfn") {
    // a kept result holds functions that live as long as the program: a property of one changes, or the name it was read from gets another
    top.push(`class W${S} { text(v) { return 'first:' + v; } num(v) { return 'num:' + v; } }`, `W${S}.prototype.text.tag = 't0';`, `const own${S} = new W${S}();`);
    top.push(`function plain${S}(v) { return 'plain:' + v; }`, `plain${S}.tag = 'p0';`, `${ANY}const tbl${S} = box${S}({ tab: (v) => 'tab:' + v });`);
    const held = {
      method: [`W${S}.prototype.text`, `out[j].method.call(own${S}, out[j].v) + '/' + out[j].method.tag`],
      instance: [`own${S}.num`, `out[j].instance.call(own${S}, out[j].v)`],
      plain: [`plain${S}`, `out[j].plain.call(null, out[j].v) + '/' + out[j].plain.tag`],
      table: [`tbl${S}.tab`, `out[j].table.call(null, out[j].v)`],
    };
    const writes = {
      method: [["methodProperty", `W${S}.prototype.text.tag = 't1';`], ["protoReplaced", `W${S}.prototype.text = function (v) { return 'assigned:' + v; };`]],
      instance: [["instanceReplaced", `own${S}.num = function (v) { return 'own:' + v; };`]],
      plain: [["functionProperty", `plain${S}.tag = 'p1';`]],
      table: [["tableReplaced", `put${S}(tbl${S}, 'tab', (v) => 'T:' + v);`]],
    };
    const first = r.pick(Object.keys(held));
    const names = Object.keys(held).filter((n) => n === first || r.chance(0.3));
    const own = names.flatMap((n) => writes[n]);
    for (const n of names) note(`progfn:${n}`);
    for (const [name, c] of own) changes.push(() => { note(`progfn:between:${name}`); return c; });
    pool = [r.pick(["'a'", "1", "''"]), r.pick(["'b'", "-1", "true"]), "'w'"];
    few = [pool[0], pool[0], pool[1]];
    body.push(`let s = typeof x + x;`);
    if (r.chance(0.5)) {
      const [name, c] = r.pick(own);
      note(`progfn:inCallee`);
      note(`progfn:between:${name}`);
      body.push(`if (x === 'w') { ${c} }`);
      few = [pool[0], pool[0], "'w'"];
    }
    body.push(`return { v: s, n: mv${S}, ${names.map((n) => `${n}: ${held[n][0]}`).join(", ")} };`);
    seenExpr = `out[j].v + ',' + out[j].n + ',' + ${names.map((n) => held[n][1]).join(" + ',' + ")}`;
  } else if (kind === "anew") {
    // a function made by each call: two results never share it
    const form = r.pick(["counter", "capture", "property"]);
    note(`anew:${form}`);
    pool = [r.pick(["'c'", "1", "''"]), r.pick(["'d'", "-1", "true"])];
    body.push(`let s = typeof x + x;`);
    if (form === "counter") body.push(`let n = 0;`, `return { v: s, n: mv${S}, next: () => ++n };`);
    else if (form === "capture") body.push(`return { v: s, n: mv${S}, next: () => s };`);
    else body.push(`const g = () => s;`, `g.tag = 'g';`, `return { v: s, n: mv${S}, next: g };`);
    seenExpr = "out[j].v + ',' + (out[j].next === out[0].next) + ',' + (j > 0 && out[j].next === out[j - 1].next) + ',' + out[j].next.call(null)";
  } else if (kind === "nul") {
    // strings equal up to a NUL inside are different keys
    const all = ["'a\\u0000b'", "'a\\u0000c'", "'a'", "'a\\u0000'", "'\\u0000'", "''", "'\\u0000b'"];
    pool = all;
    few = r.chance(0.5) ? [all[0], all[1], all[r.int(all.length)]] : [r.pick(all), r.pick(all), r.pick(all)];
    body.push(`let s = x.length + ':' + x;`);
    seenExpr = "JSON.stringify(out[j].v) + ',' + out[j].n";
  } else {
    top.push(`${ANY}const buf${S} = box${S}(Buffer.from('ab'));`, `${ANY}const u8${S} = box${S}(new Uint8Array([97, 98]));`);
    const prim = [r.pick(["'ab'", "''", "1", "'97'"]), r.pick(["'ab'", "-1", "97", "'a'"])];
    pool = [...prim, ...prim, r.pick([`buf${S}`, `u8${S}`, `buf${S}`]), r.pick([`u8${S}`, `Buffer.from('ab')`, `new Uint8Array([1])`])];
    body.push(`let s = typeof x;`, `if (typeof x === 'object' && x !== null) { s += 'len' + x.length + ':' + x[0]; } else { s += x; }`);
    if (r.chance(0.4)) body.push(`s += String(x);`);
    changes.push(() => { note("bytes:mutated"); return `bump${S}(buf${S});`; }, () => { note("bytes:mutated"); return `bump${S}(u8${S});`; });
  }
  body.push(`return { v: s, n: mv${S} };`);
  const params = hints ? `/** @type {any} */ x, /** @type {any} */ h` : `/** @type {any} */ x`;
  top.push(`/** @returns {any} */\nfunction f${S}(${params}) {\n  ${body.join("\n  ")}\n}`);

  const len = r.pick([4, 6, 8, 12, 20]);
  const drawn = few ?? [r.pick(pool), r.pick(pool), r.pick(pool)].slice(0, 1 + r.int(3));
  const fewH = hints ? [r.pick(hints), r.pick(hints)] : null;
  const src = Array.from({ length: len }, () => r.pick(r.chance(0.8) ? drawn : pool));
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
  if (delBody !== null) top.push(`function del${S}(/** @type {any} */ o, /** @type {any} */ k) { ${delBody} }`);
  top.push(
    [`function run${S}(/** @type {any} */ src, /** @type {any} */ hs) {`, `  ${ANY}const out = [];`,
      `  for (let i = 0; i < src.length; i++) { out[i] = f${S}(${at}${hints ? ", hs[i]" : ""}); }`, `  ${after}`,
      `  ${ANY}const seen = [];`, `  for (let j = 0; j < out.length; j++) { seen.push(${seenExpr}); }`, `  return seen.join(';');`, `}`].join("\n"),
  );
  const main = [`function main${S}() {`, `try {`];
  if (kind === "inst" || kind === "optfield" || kind === "rows") main.push(`  setup${S}();`);
  for (let round = 0; round < 3; round++) {
    main.push(`  { ${ANY}const src = [${items.join(", ")}]; ${ANY}const hs = [${hs ? hs.join(", ") : ""}];`,
      `    try { console.log('${seed} r${round} ' + run${S}(src, hs)); } catch (e) { console.log('${seed} r${round} threw ' + e.message); } }`);
    if (round < 2 && r.chance(0.6)) main.push(`  ${r.pick(changes)()}`);
  }
  if (restore) main.push(`  ${restore}`);
  main.push(`  console.log('${seed} eff ' + B${S} + ' ' + G${S} + ' ' + mv${S});`, `} catch (e) { console.log('${seed} case threw ' + e.message); }`, `}`);
  main.push(`if (WHICH === 0 || WHICH === ${seed + 1}) CHAIN = CHAIN.then(main${S});`);
  top.push(main.join("\n"));
  for (const name of delNames) top.push(`function del_${name}${S}(/** @type {any} */ o) { delete o.${name}; }`);
  return { code: `// ---- seed ${seed}\n${top.join("\n")}`, tags: [...tags] };
}

/* The coverage gate of the new shapes: [tag, "hit" | "look", seeds needed]. "hit": the built program answered from its cache in that many
 * compiled seeds. "look": the rule says nothing may be stored there, so what proves the site was reached is a lookup. */
const each = (mode, min, tags) => tags.map((t) => [t, mode, min]);
export const GATE = [
  ...each("hit", 3, ["new:inst", "new:ctor", "new:bytes", "new:fnval", "new:asuintn", "new:freshbuf", "new:optfield", "new:rows", "new:fromdyn", "new:byval", "new:nul", "new:progfn", "inst:table"]),
  ...each("look", 3, ["new:stateclo", "new:anew"]),
  ...each("hit", 1, [
    "bytes:mutated", "freshbuf:moduleBytes", "freshbuf:moduleBytesWritten",
    "fromdyn:between:arr", "fromdyn:between:arrPush", "fromdyn:between:buf", "fromdyn:between:u8", "fromdyn:between:tableSet",
    "optfield:between:delete", "optfield:between:deleteSet", "optfield:between:shadow", "optfield:between:setUndefined",
    "rows:between:ownKey", "rows:between:set", "rows:between:delete", "rows:between:shadow", "rows:pairs:over8",
    "byval:direct", "byval:table", "byval:param", "stateclo:pureTwin", "elementGetter",
    "progfn:method", "progfn:instance", "progfn:plain", "progfn:table", "progfn:inCallee",
    "progfn:between:methodProperty", "progfn:between:protoReplaced", "progfn:between:instanceReplaced", "progfn:between:functionProperty",
    "progfn:between:tableReplaced",
  ]),
  ...each("look", 1, ["fromdyn:callerWrites", "stateclo:call", "stateclo:variable", "freshbuf:returned", "anew:counter", "anew:capture", "anew:property"]),
];
