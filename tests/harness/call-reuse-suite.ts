/* The call-reuse tests (ir/call-reuse.ts), split by program into the parts call-reuse-NN.test.ts so that no one file holds up a CI shard: all the
 * tests of one program are in one part, where each of its builds is made once.
 *
 * SCRIPTC_CALLREUSE=report names the loop sites whose shape allows an earlier call result, and why the others miss. The misses are the positive
 * control of the qualifying ones: the same programs, one thing done with a result that the shape forbids.
 *
 * The compiler reads no SCRIPTC_SAN, so a build here is the same on both lanes. The san lane runs only what it builds sanitized: the tests that
 * ask for it, and those of 28520-28529. Everything else runs on the plain lane (and Windows) and is skipped there. */
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const corpus = join(import.meta.dirname, "../corpus");
const linux = process.platform === "linux";
const sanLane = linux && process.env["SCRIPTC_SAN"] === "1";

// the lines are printed by the frontend pass, so the build must be a miss of the early cache: its key holds the output paths, new on each call
async function report(row: string): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-callreuse-"));
  const entry = join(corpus, `${row}.cjs`);
  const writes: string[] = [];
  process.env["SCRIPTC_CALLREUSE"] = "report";
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    writes.push(String(chunk));
    return true;
  });
  try {
    const binary = join(dir, exeName("m"));
    const r = await compile(entry, { outPath: binary, outDir: dir, backend: "c" });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  } finally {
    spy.mockRestore();
    delete process.env["SCRIPTC_CALLREUSE"];
  }
  const lines = writes.join("").split("\n").filter((l) => l.startsWith("CALLREUSE "));
  console.log(`${row}\n${lines.join("\n")}`);
  return lines;
}

// a call through a function value has no name to show
const sites = (lines: string[], kind: "qualifies" | "miss"): string[] => lines.filter((l) => l.startsWith(`CALLREUSE ${kind} `) && /-> (\S*conv|\(not a direct call\))/.test(l));

const rows = readdirSync(corpus).filter((f) => /^28(3[5-9]\d|40[5-9]|41\d|4[2-6]\d|52\d)-.*\.cjs$/.test(f)).map((f) => f.slice(0, -4));

/* The programs the pass rewrites nothing in: they link none of the runtime, so an audit of them has nothing to read. */
const NOT_REWRITTEN = new Set([
  "28355-a-call-that-threw-is-called-again",
  "28357-b-a-captured-variable-changes-between-equal-calls",
  "28359-c-two-equal-calls-give-two-objects",
  "28360-c-a-write-to-one-result-does-not-reach-another",
  "28361-c-equal-results-are-two-members-of-a-set",
  "28362-c-a-callback-that-receives-a-result-writes-it",
  "28364-c-a-closure-in-a-result-keeps-its-own-counter",
  "28374-a-loop-with-equal-calls-that-waits-between-them",
  "28385-a-method-of-a-result-called-on-it-writes-its-own-record",
  "28388-a-result-that-is-enumerated-spread-or-deleted-from",
  "28390-a-counter-the-callee-reads-changes-between-equal-calls",
  "28391-an-operand-read-through-an-accessor-changes-between-equal-calls",
  "28420-the-caller-writes-each-result",
  "28421-two-periods-give-two-map-keys",
  "28422-a-callee-that-counts-its-calls",
  "28424-an-element-whose-conversion-has-an-effect",
  "28425-a-bigint-a-number-and-its-text",
  "28426-the-element-of-the-last-period-is-written-after-its-call",
  "28427-the-callee-writes-the-element-array-through-an-alias",
  "28428-the-loop-writes-the-definition-between-equal-elements",
  "28429-the-element-object-is-changed-after-its-call",
  "28430-the-callee-is-replaced-half-way",
  "28431-a-property-set-on-a-returned-function",
  "28432-the-callee-throws-in-the-second-period",
  "28433-an-await-between-two-periods",
  "28434-a-period-that-breaks-and-comes-back",
  "28435-the-array-shrinks-inside-the-callee",
  "28436-the-second-run-of-the-loop-starts-clean",
  "28437-the-window-is-empty-at-every-entry-of-the-loop",
  "28438-the-loop-counter-is-module-state-the-callee-reads",
  "28440-an-argument-is-converted-by-its-tojson-and-tostring",
  "28444-an-operand-read-through-a-class-getter",
  "28459-read-by-index-an-operand-read-through-a-class-getter",
  "28466-the-body-changes-a-property-of-the-function-between-turns",
]);

// one build per program, backend and mode: every SCRIPTC_ variable set here is part of what is built
const built = new Map<string, Promise<string>>();
function build(entry: string, backend: "c" | "llvm", sanitize: boolean, audit: "1" | "plant" | undefined, shipped: boolean, mode: "1" | "0" | null): Promise<string> {
  const key = JSON.stringify([entry, backend, sanitize, audit, shipped, mode]);
  let binary = built.get(key);
  if (binary === undefined) {
    binary = (async () => {
      const dir = mkdtempSync(join(tmpdir(), "scriptc-callreuse-"));
      const out = join(dir, exeName("m"));
      if (mode !== null) process.env["SCRIPTC_CALLREUSE"] = mode;
      // the rows are short on purpose: they take the cache from the first call, the shipped threshold has its own test
      if (!shipped) process.env["SCRIPTC_CALLREUSE_MIN"] = "0";
      if (audit !== undefined) process.env["SCRIPTC_CALLREUSE_AUDIT"] = audit;
      try {
        const r = await compile(entry, { outPath: out, outDir: dir, backend, sanitize });
        if (!r.ok) throw new Error(r.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
      } finally {
        delete process.env["SCRIPTC_CALLREUSE"];
        delete process.env["SCRIPTC_CALLREUSE_AUDIT"];
        delete process.env["SCRIPTC_CALLREUSE_MIN"];
      }
      return out;
    })();
    built.set(key, binary);
  }
  return binary;
}
const underNode = new Map<string, SpawnSyncReturns<string>>();

// audit: every body without a mark counts its entries, and one that no door saw ends the program (docs/flags-and-env.md)
async function reused(row: string, backend: "c" | "llvm", sanitized = false, audit?: "1" | "plant", shipped = false, differs = false, mode: "1" | "0" | null = "1"): Promise<number> {
  // a row of the corpus: .cjs unless the name says otherwise
  const entry = resolve(corpus, row.endsWith(".ts") ? row : `${row}.cjs`);
  const sanitize = sanitized || (sanLane && audit !== "plant" && /(^|[\\/])2852\d-/.test(row));
  const binary = await build(entry, backend, sanitize, audit, shipped, mode);
  let node = underNode.get(entry);
  if (node === undefined) {
    node = spawnSync(process.execPath, [...(row.endsWith(".ts") ? ["--experimental-strip-types"] : []), entry], { encoding: "utf8" });
    underNode.set(entry, node);
  }
  expect(node.status).toBe(0); // a program that fails under Node compares equal to one that fails here, and tests nothing
  const own = spawnSync(binary, [], { env: { ...process.env, SCRIPTC_CALLREUSE_STATS: "1" }, encoding: "utf8" });
  const m = /scriptc callreuse: find=(\d+) hit=(\d+) /.exec(own.stderr);
  const born = /fnold=(\d+) fnborn=(\d+) births=(\d+)/.exec(own.stderr);
  console.log(`REUSED ${row} ${backend}${sanitize ? " san" : ""} find=${m?.[1] ?? "-"} hit=${m?.[2] ?? "-"} fnold=${born?.[1] ?? "-"} fnborn=${born?.[2] ?? "-"} births=${born?.[3] ?? "-"} adapted=${/fnadapted=(\d+)/.exec(own.stderr)?.[1] ?? "-"}`);
  if (differs) {
    console.log(`PLANT-BORN ${row} ${backend} status=${own.status} same=${own.stdout === node.stdout}`);
    expect(own.stdout).not.toBe(node.stdout);
    return m === null ? 0 : Number(m[2]);
  }
  if (audit === "plant") {
    console.log(`PLANT ${row} ${backend} status=${own.status} signal=${own.signal} ${/scriptc callreuse audit: .*/.exec(own.stderr)?.[0] ?? "no audit line"}`);
    expect(own.stderr).toMatch(/callreuse audit: a body entered without a door: (\S*%lean|\(engine code\))/);
    expect(own.status).not.toBe(0);
    return 0;
  }
  expect(own.stderr).not.toContain("callreuse audit:");
  // only a program named in NOT_REWRITTEN may print no line: a pass that stopped rewriting, or a runtime that lost its report, is red
  if (audit === "1" && NOT_REWRITTEN.has(row)) {
    expect(m, `${row} is listed as not rewritten and printed a report line`).toBeNull();
  } else if (audit === "1") {
    expect(m, `${row}: no report line`).not.toBeNull();
    const k = /checked=(\d+) full=(\d+) differ=(\d+) epochmoved=(\d+) planted=(\d+) caught=(\d+) equal=(\d+) capplant=(\d+) capcaught=(\d+)/.exec(own.stderr);
    console.log(`CHECKED ${row} ${backend} ${k?.[0] ?? "-"}`);
    // a run that says nothing is no clean run
    const [checked, full, differ, moved, planted, caught, equal, capplant, capcaught] = (k ?? []).slice(1).map(Number);
    expect([differ, moved]).toEqual([0, 0]);
    expect(full).toBe(checked);
    expect(planted).toBe(caught! + equal!);
    expect(capcaught).toBe(capplant);
    if (row.includes("28526-")) expect(capplant).toBeGreaterThan(0);
  }
  expect(own.stdout).toBe(node.stdout);
  expect(own.status).toBe(node.status);
  return m === null ? 0 : Number(m[2]);
}

/* cpucore's programs again with their results read by index, so that each loop is judged by its hazard and not by how it prints. The wrong reuse
 * each one is written against is put into its source first: under Node it has to change what the program says, or the form tests nothing. */
const byIndex: [string, string, string, string][] = [
  ["28450-read-by-index-a-callee-that-counts-its-calls", "const planted = new Map();\nconst reuse = (...a) => (planted.has(a[0]) ? planted : planted.set(a[0], conv(...a))).get(a[0]);\n", "out[i] = conv(", "out[i] = reuse("],
  ["28451-read-by-index-an-element-whose-conversion-has-an-effect", "const planted = new Map();\nconst reuse = (...a) => (planted.has(a[0]) ? planted : planted.set(a[0], conv(...a))).get(a[0]);\n", "out[i] = conv(", "out[i] = reuse("],
  ["28452-read-by-index-a-bigint-a-number-and-its-text", "const planted = new Map();\nconst reuse = (...a) => (planted.has(String(a[0])) ? planted : planted.set(String(a[0]), conv(...a))).get(String(a[0]));\n", "out[i] = conv(", "out[i] = reuse("],
  ["28453-read-by-index-the-callee-writes-the-element-array-through-an-alias", "const planted = [];\nconst reuse = (x, i) => (planted[i % 2] ??= conv(x));\n", "out[i] = conv(list[i])", "out[i] = reuse(list[i], i)"],
  ["28454-read-by-index-a-period-that-breaks-and-comes-back", "const planted = [];\nconst reuse = (x, i) => (planted[i % 2] ??= conv(x));\n", "out[i] = conv(src[i])", "out[i] = reuse(src[i], i)"],
  ["28455-read-by-index-the-array-shrinks-inside-the-callee", "const planted = new Map();\nconst reuse = (...a) => (planted.has(a[0]) ? planted : planted.set(a[0], conv(...a))).get(a[0]);\n", "out[i] = conv(", "out[i] = reuse("],
  ["28456-read-by-index-the-second-run-of-the-loop-starts-clean", "const planted = new Map();\nconst reuse = (...a) => (planted.has(a[0]) ? planted : planted.set(a[0], conv(...a))).get(a[0]);\n", "out[i] = conv(", "out[i] = reuse("],
  ["28457-read-by-index-the-window-is-empty-at-every-entry-of-the-loop", "const planted = new Map();\nconst reuse = (...a) => (planted.has(a[0]) ? planted : planted.set(a[0], conv(...a))).get(a[0]);\n", "out[i] = conv(", "out[i] = reuse("],
  ["28458-read-by-index-an-argument-is-converted-by-its-tojson-and-tostring", "const planted = new Map();\nconst reuse = (...a) => (planted.has(a[0]) ? planted : planted.set(a[0], conv(...a))).get(a[0]);\n", "out[i] = conv(", "out[i] = reuse("],
  ["28459-read-by-index-an-operand-read-through-a-class-getter", "let k0;\n", "conv(src[i], o.k)", "conv(src[i], (k0 ??= o.k))"],
];
/* Adapters. These programs compare the identity of a function a result holds, which a build without the reuse may answer differently from
 * Node: they are no corpus rows. Written as mysql2 is: untyped, the writers in a module of their own. An untyped caller is what makes the
 * adapters in the real program. */
const PACKET = `'use strict';
class Packet {
  constructor() {
    this.out = '';
  }
  put(x) {
    this.out += '>' + x;
  }
  wide(x, n) {
    this.out += '<' + x + n;
  }
}
module.exports = Packet;
`;
const MAIN = (loop: string): string => `'use strict';
const Packet = require('./packet.cjs');
const { field } = require('./params.cjs');
function run() {
  const src = ['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b'];
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = field(src[i]);
  const sink = new Packet();
  let s = '';
  ${loop}
  console.log(s, sink.out);
}
run();
`;
const SAME = `for (let i = 2; i < out.length; i++) {
    s += (out[i].f === out[i - 2].f) + ',';
    out[i].f.call(sink, out[i].v);
  }`;
const params = (body: string): string => `'use strict';
const Packet = require('./packet.cjs');
function writeText(x) {
  this.out += '<' + x;
}
const HELD = { out: '' };
function field(x) {
  ${body}
}
module.exports = { field };
`;
// the variable takes the shape of its first method, as toParameter's writer does: a function of another shape is adapted on the way in
const older = (f: string): [string, string] => [params(`let w = Packet.prototype.wide;
  if (x !== 'none') w = ${f};
  return { f: w, v: x };`), MAIN(SAME)];
const adapterRows: [string, [string, string], boolean][] = [
  ["28521-adapter-over-a-method-of-the-prototype", older("Packet.prototype.put"), true],
  ["28522-adapter-over-a-function-of-the-module", older("writeText"), true],
  ["28523-a-function-made-by-the-call", older("function (z) { this.out += z + x; }"), false],
  ["28524-a-function-made-by-the-call-over-an-older-one", older("function (z) { Packet.prototype.put.call(this, z + x); }"), false],
  ["28525-a-bound-function", older("writeText.bind(HELD)"), false],
  ["28526-a-method-closed-over-a-number-made-by-the-call", [`'use strict';
function encoder(bytes) {
  return function (v) {
    this.out += v + bytes;
  };
}
function field(x) {
  const bytes = x === 'a' ? 4 : 8;
  return { length: bytes, writer: encoder(bytes), value: x };
}
module.exports = { field };
`, MAIN(`for (let i = 0; i < out.length; i++) out[i].writer.call(sink, out[i].value);`)], true],
  // equal contents stand for one another only while nobody assigns the cell
  ["28527-a-method-that-assigns-its-captured-number", [`'use strict';
function counter(n) {
  return function (by) {
    n += by;
    this.out += n + ';';
  };
}
function field(x) {
  return { value: x, writer: counter(x === 'a' ? 1 : 2) };
}
module.exports = { field };
`, MAIN(`for (let i = 0; i < out.length; i++) out[i].writer.call(sink, 10);`)], false],
  ["28528-a-method-beside-one-that-assigns-the-same-number", [`'use strict';
function field(x) {
  let n = x === 'a' ? 1 : 2;
  return {
    read: function () {
      this.out += n + ';';
    },
    bump: function () {
      n++;
    },
  };
}
module.exports = { field };
`, MAIN(`for (let i = 0; i < out.length; i++) {
    out[i].bump.call(sink);
    out[i].read.call(sink);
  }`)], false],
  ["28529-a-method-that-assigns-through-a-closure-made-inside-it", [`'use strict';
function counter(n) {
  return function (by) {
    const add = () => {
      n += by;
    };
    add();
    this.out += n + ';';
  };
}
function field(x) {
  return { value: x, writer: counter(x === 'a' ? 1 : 2) };
}
module.exports = { field };
`, MAIN(`for (let i = 0; i < out.length; i++) out[i].writer.call(sink, 10);`)], false],
];

const BACKENDS = ["c", "llvm"] as const;
type Lane = "plain" | "san" | "both";
const runs: Record<Lane, boolean> = { plain: !sanLane, san: sanLane, both: true };
type Add = (program: string, name: string, fn: () => unknown, lane?: Lane) => void;

/* The tests, each under the program it builds. */
function cases(adapterDir: string): [string, (add: Add) => void][] {
  const adapter = (name: string): string => join(adapterDir, name, "main");
  const rowLane = (row: string): Lane => (/^2852\d-/.test(row) ? "both" : "plain");
  return [
    ["call reuse report", (add) => {
      const reportOf = (program: string, name: string, fn: (lines: string[]) => void): void => add(program, name, async () => fn(await report(program)));
      for (const row of ["28366-d-a-number-a-string-and-the-empty-string-are-three-keys", "28371-the-hinted-integer-shape-gives-the-same-values"]) {
        reportOf(row, `report qualifies ${row}`, (lines) => expect(sites(lines, "qualifies")).toHaveLength(1));
      }
      reportOf("28373-every-way-out-of-a-loop-with-equal-calls", "report refuses a loop that jumps out to an outer label", (lines) => {
        expect(sites(lines, "miss").filter((l) => l.includes("jumps out to the label"))).toHaveLength(1);
        expect(sites(lines, "qualifies")).toHaveLength(3); // break and continue, return, throw
      });
      // rows that guard something other than the key: each one's site, or the reason it has none, so that a wider rule cannot pass in silence
      for (const [row, why] of [
        ["28355-a-call-that-threw-is-called-again", "the loop also does libCall dyn.keySet"],
        ["28357-b-a-captured-variable-changes-between-equal-calls", "not a direct call"],
        ["28364-c-a-closure-in-a-result-keeps-its-own-counter", "an element leaves through a dynInvoke"],
        ["28374-a-loop-with-equal-calls-that-waits-between-them", "the loop also does"],
      ] as const) {
        reportOf(row, `report finds no site in ${row}`, (lines) => {
          expect(sites(lines, "qualifies")).toHaveLength(0);
          expect(sites(lines, "miss")).toHaveLength(1);
          expect(sites(lines, "miss")[0]).toContain(why);
        });
      }
      for (const row of [
        "28356-b-the-argument-object-changes-between-equal-calls",
        "28363-c-a-buffer-in-a-result-is-written-by-its-reader",
        "28367-d-strings-are-compared-by-content",
        "28375-an-array-in-a-result-is-written-by-its-reader",
        "28376-a-closure-that-counts-is-called-through-a-result",
        "28377-a-call-that-throws-inside-the-loop-body",
      ]) {
        reportOf(row, `report has a site in ${row}`, (lines) => expect(sites(lines, "qualifies")).toHaveLength(1));
      }
      // a program that only links the eval engine keeps its sites: the engine is judged when it runs
      reportOf("28379-a-loop-with-equal-calls-beside-an-eval-that-never-runs", "report has a site in a program that links the engine without starting it", (lines) => {
        expect(sites(lines, "qualifies")).toHaveLength(1);
        expect(lines.filter((l) => l.startsWith("CALLREUSE summary sites=1 "))).toHaveLength(1);
      });
      reportOf("28371-the-hinted-integer-shape-gives-the-same-values", "report keys an argument read by name on those values", (lines) => {
        expect(sites(lines, "qualifies")[0]).toMatch(/key=\[value,fields\((columnType,flags|flags,columnType)\)\]/);
      });
      for (const row of ["28359-c-two-equal-calls-give-two-objects", "28360-c-a-write-to-one-result-does-not-reach-another", "28361-c-equal-results-are-two-members-of-a-set", "28362-c-a-callback-that-receives-a-result-writes-it"]) {
        reportOf(row, `report misses ${row}`, (lines) => {
          expect(sites(lines, "qualifies")).toHaveLength(0);
          expect(sites(lines, "miss")).toHaveLength(1);
        });
      }
      // a function read as anything but the callee of `.call` is listed: no record may be shared that has one under that name
      reportOf("28387-the-identity-of-a-function-in-a-result-is-its-own", "report lists the names a function may not be shared under", (lines) => {
        const q = sites(lines, "qualifies");
        expect(q.length).toBeGreaterThan(0);
        for (const l of q) expect(l).toMatch(/read=\[([^\]]*,)?f(,[^\]]*)?\]/);
      });
      reportOf("28386-a-function-of-a-result-called-with-another-receiver", "report has a site where a function of a result gets another receiver", (lines) => {
        expect(sites(lines, "qualifies")).toHaveLength(1);
        expect(sites(lines, "qualifies")[0]).toMatch(/read=\[value\]/);
      });
      for (const [row, loops] of [
        ["28385-a-method-of-a-result-called-on-it-writes-its-own-record", 1],
        ["28388-a-result-that-is-enumerated-spread-or-deleted-from", 4],
      ] as const) {
        reportOf(row, `report refuses every loop of ${row}`, (lines) => {
          expect(sites(lines, "qualifies")).toHaveLength(0);
          expect(sites(lines, "miss")).toHaveLength(loops);
        });
      }
      reportOf("28390-a-counter-the-callee-reads-changes-between-equal-calls", "report refuses a loop whose counter the callee can read", (lines) => {
        expect(sites(lines, "qualifies")).toHaveLength(0);
      });
    }],
    ["call reuse rewrite", (add) => {
      for (const row of rows) {
        add(row, `reuse on: ${row} answers as Node on C`, () => reused(row, "c"), rowLane(row));
        add(row, `reuse on: ${row} answers as Node on LLVM`, () => reused(row, "llvm"), rowLane(row));
      }
      for (const backend of BACKENDS) {
        const row = "28396-one-result-held-by-eight-elements-outlives-seven-of-them";
        add(row, `reuse on: one result held by eight elements, sanitized ${backend}`, async () => expect(await reused(row, backend, true)).toBeGreaterThan(0), "san");
      }
      for (const row of ["28366-d-a-number-a-string-and-the-empty-string-are-three-keys", "28371-the-hinted-integer-shape-gives-the-same-values", "28386-a-function-of-a-result-called-with-another-receiver"]) {
        add(row, `reuse on: ${row} hands out earlier results`, async () => expect(await reused(row, "llvm")).toBeGreaterThan(0));
      }
      // a function older than the call is handed out under any name; one made by the call is not where two of them can be told apart
      for (const [row, what] of [
        ["28460-a-function-older-than-the-call-is-the-same-one-on-every-turn", "a function older than the call is handed out"],
        ["28461-a-method-of-a-prototype-handed-back-by-the-callee", "a method of a prototype handed back"],
        ["28467-an-older-function-handed-back-by-a-callee-that-makes-others", "an older function beside others the callee makes is handed out"],
        ["28469-a-method-of-a-class-prototype-handed-back-by-the-callee", "a method of a class prototype handed back"],
      ] as const) {
        for (const backend of BACKENDS) add(row, `reuse on: ${what}, ${backend}`, async () => expect(await reused(row, backend)).toBeGreaterThan(0));
      }
      const fresh = [
        "28462-a-fresh-function-that-captures-itself-is-new-on-every-turn",
        "28463-a-fresh-function-whose-prototype-points-back-is-new-on-every-turn",
        "28464-one-fresh-function-in-two-fields-is-new-on-every-turn",
        "28465-a-fresh-function-captured-by-another-fresh-one-is-new-on-every-turn",
      ];
      for (const row of fresh) {
        add(row, `reuse on: ${row} is never handed out, both backends`, async () => {
          expect(await reused(row, "c")).toBe(0);
          expect(await reused(row, "llvm")).toBe(0);
        });
        // their control: with every function counted as older than its call, the same programs tell the difference
        add(row, `audit: ${row} planted as older prints something else`, async () => expect(await reused(row, "llvm", false, "plant", false, true)).toBeGreaterThan(0));
      }
      // every hit of every row, its call made again and compared; on the row whose keys give different values the control is told apart
      for (const row of rows) {
        add(row, `audit: every reused result of ${row} is what the call answers`, async () => {
          await reused(row, "llvm", false, "1");
          await reused(row, "c", false, "1");
        }, rowLane(row));
      }
      for (const backend of BACKENDS) {
        const older = "28460-a-function-older-than-the-call-is-the-same-one-on-every-turn";
        add(older, `audit: the record of another key is told apart, ${backend}`, () => reused(older, backend, false, "1"));
        // the auditor's own control: the twin that writes older state left unmarked, and its thunk arm silent
        const twin = "28381-a-lean-twin-of-a-reached-function-writes-older-state.ts";
        add(twin, `audit: a planted escape ends the program, ${backend}`, () => reused(twin, backend, false, "plant"));
        add(twin, `audit: the same program passes as shipped, ${backend}`, async () => {
          await reused(twin, backend, false, "1");
          await reused(twin, backend);
        });
        // twenty different values switch the looking off; the repeating tail behind them is still met
        const tail = "28446-many-different-values-before-a-long-repeating-tail";
        add(tail, `reuse on: a repeating tail behind differing values is handed out again, ${backend}`, async () => expect(await reused(tail, backend)).toBeGreaterThan(150));
        // as shipped: a loop of eight calls or fewer is left alone, a long one still meets its repeating values
        add(tail, `audit: a program with a report line built with the pass off is red, ${backend}`, async () => {
          await expect(reused(tail, backend, false, "1", true, false, "0")).rejects.toThrow(/no report line/);
        });
        add(tail, `the pass is on with nothing set and off under 0, ${backend}`, async () => {
          expect(await reused(tail, backend, false, undefined, true, false, null)).toBeGreaterThan(0);
          expect(await reused(tail, backend, false, undefined, true, false, "0")).toBe(0);
        });
        const inner = "28416-each-entry-of-an-inner-loop-starts-clean";
        add(inner, `reuse on: the shipped threshold leaves a short loop alone, ${backend}`, async () => {
          expect(await reused(inner, backend, false, undefined, true)).toBe(0);
          expect(await reused(tail, backend, false, "1", true)).toBeGreaterThan(150);
        });
      }
      // the engine is a door: a kept result is handed out again until engine code runs, and never across it
      const engine: [string, number][] = [
        ["28447-engine-code-called-on-one-turn-moves-what-the-callee-reads", 5],
        ["28448-an-engine-getter-gives-a-new-value-from-one-turn-on", 3],
        ["28449-an-engine-job-runs-between-two-entries-of-the-loop", 4],
      ];
      // each kind of state change from inside a loop the judge accepts: results are handed out again until the turn it happens, and none after it
      const changing: [string, number][] = [["28405-the-callee-writes-what-it-reads-on-one-turn", 5], ["28406-the-callee-draws-a-number-on-one-turn", 5], ["28407-one-element-converts-with-an-effect", 5], ["28408-a-number-a-bigint-and-their-texts-repeat", 4], ["28409-the-callee-writes-an-element-still-to-come", 4], ["28410-the-callee-writes-the-definition-it-is-given", 5], ["28411-the-callee-changes-an-element-object", 5], ["28412-the-callee-replaces-the-function-it-calls", 4], ["28413-one-element-is-read-through-a-getter", 5], ["28414-the-callee-throws-on-one-turn-of-each-run", 6], ["28415-the-callee-shortens-the-array-on-one-turn", 3], ["28416-each-entry-of-an-inner-loop-starts-clean", 4], ["28417-the-callee-stringifies-on-one-turn", 5]];
      for (const [row, hits] of [...engine, ...changing]) {
        for (const backend of BACKENDS) {
          add(row, `${row} on ${backend} hands out ${hits} results`, async () => {
            expect(await reused(row, backend)).toBe(hits);
            expect(await reused(row, backend, false, "1")).toBe(hits);
          });
        }
      }
      // the auditor's control for the engine: its door left shut under a getter no statement of the callee gives away
      for (const backend of BACKENDS) {
        const getter = "28448-an-engine-getter-gives-a-new-value-from-one-turn-on";
        add(getter, `audit: a planted engine entry ends the program, ${backend}`, () => reused(getter, backend, false, "plant"));
      }
    }],
    ["call reuse through an adapter", (add) => {
      for (const [name, , hits] of adapterRows) {
        for (const backend of BACKENDS) {
          add(name, `${name} on ${backend}, reused: ${hits}`, async () => {
            const n = await reused(adapter(name), backend);
            if (hits) expect(n).toBeGreaterThan(0);
            else expect(n).toBe(0);
          }, "both");
        }
        // the control of the refusals: a function made by the call counted as older
        if (!hits) add(name, `audit: ${name} planted as older prints something else`, async () => expect(await reused(adapter(name), "llvm", false, "plant", false, true)).toBeGreaterThan(0));
      }
      // a function made by the call with captures of its own: the reused one and the one made again hold the same values
      const captured = "28526-a-method-closed-over-a-number-made-by-the-call";
      for (const backend of BACKENDS) {
        add(captured, `audit: a captured number and string compare by value, ${backend}`, async () => expect(await reused(adapter(captured), backend, false, "1")).toBeGreaterThan(0), "both");
      }
    }],
    ["call reuse, results read by index", (add) => {
      for (const [row, head, from, to] of byIndex) {
        add(row, `${row}: a wrong reuse shows under Node`, () => {
          const source = readFileSync(join(corpus, `${row}.cjs`), "utf8");
          expect(source).toContain(from);
          const dir = mkdtempSync(join(tmpdir(), "scriptc-callreuse-"));
          const planted = join(dir, "planted.cjs");
          writeFileSync(planted, source.replace("'use strict';\n", `'use strict';\n${head}`).replace(from, to));
          const run = (file: string): string => spawnSync(process.execPath, [file], { encoding: "utf8" }).stdout;
          expect(run(planted)).not.toBe(run(join(corpus, `${row}.cjs`)));
          expect(run(planted)).not.toBe("");
        });
        add(row, `${row}: judgement`, () => report(row));
        for (const backend of BACKENDS) {
          add(row, `${row} on ${backend}, audited`, () => reused(row, backend, false, "1"));
          add(row, `${row} on ${backend}, sanitized and audited`, async () => {
            await reused(row, backend, true, "1");
            await reused(row, backend, true);
          }, "san");
        }
      }
    }],
  ];
}

/* One part of `parts`: the programs are dealt out in the order of their names. */
export function defineCallReuseSuite(part: number, parts: number): void {
  const adapterDir = mkdtempSync(join(tmpdir(), "scriptc-callreuse-adapt-"));
  const all = cases(adapterDir);
  const programs = new Set<string>();
  for (const [, body] of all) body((program) => programs.add(program));
  const mine = new Set([...programs].sort().filter((_, i) => i % parts === part - 1));
  for (const [name, [lib, main]] of adapterRows) {
    if (!mine.has(name)) continue;
    mkdirSync(join(adapterDir, name));
    writeFileSync(join(adapterDir, name, "packet.cjs"), PACKET);
    writeFileSync(join(adapterDir, name, "params.cjs"), lib);
    writeFileSync(join(adapterDir, name, "main.cjs"), main);
  }
  for (const [title, body] of all) {
    const selected: [string, () => unknown, Lane][] = [];
    body((program, name, fn, lane = "plain") => {
      if (mine.has(program)) selected.push([name, fn, lane]);
    });
    if (selected.length === 0) continue;
    describe(title, () => {
      for (const [name, fn, lane] of selected) {
        test.runIf(runs[lane])(name, async () => {
          await fn();
        });
      }
    });
  }
}
