/* `await import("better-sqlite3")` in the STATIC lane — the seam, and the
 * refusals around it.
 *
 * sqlite.test.ts pins the driver itself: 64 cells reached through a
 * static `import Database from "better-sqlite3"`. This file pins the
 * OTHER way in. The static lane serves better-sqlite3 itself over the
 * vendored amalgamation, so an `import()` of it names the same package
 * and answers the same namespace — a resolved promise of an object with
 * better-sqlite3's three export names on it, each a TRAP function. Every
 * use of the namespace is decided by TYPE and never by the value: `new
 * ns.default(path)` is claimed by its result type (lowerSqliteNew never
 * lowers its callee) and `ns.default` as a VALUE is refused by name —
 * but only while the namespace still HAS that type. One `: unknown`
 * annotation on the binding and every read is a plain dynamic member
 * access, which is why the VALUES have to be right too.
 *
 * ── the row this file exists to keep closed ───────────────────────────
 *
 * Routing a dynamic import to the WRONG module is silent and
 * catastrophic — a database that opens, accepts writes, and is not the
 * one the program meant. So which module answered is PROVED here, not
 * inferred, three ways that fail differently:
 *
 *   the decoy      the fixture runs in a directory where a REAL
 *                  better-sqlite3 package is installed whose only export
 *                  throws "DECOY WAS LOADED". Node in that directory
 *                  loads it and dies; the compiled binary answers every
 *                  cell. The control is ARMED — the decoy is proved
 *                  loadable in the same test — so "the decoy did not
 *                  load" cannot be an inert instrument.
 *   the link gate  a program that never names better-sqlite3 pays
 *                  nothing, and `await import("better-sqlite3")` pays the
 *                  ENGINE whether or not the namespace is constructed
 *                  from. That second half is new, and it is the price of
 *                  the namespace's exports being real callables rather
 *                  than trap functions: the value a widened namespace
 *                  hands out opens databases, so the amalgamation is
 *                  part of what the import costs — which is also what
 *                  the import costs under Node, where it loads the addon.
 *                  The gate now bounds the CONSTRUCTION's own cost
 *                  instead, which is a call site and not a database
 *                  engine.
 *   the cells      every line matches better-sqlite3 13.0.3, on BOTH
 *                  backends. A driver that half-answered would diverge
 *                  here long before it diverged anywhere a user looks.
 *
 * ── and the boundary that must survive ────────────────────────────────
 *
 * A dynamic import whose specifier does not FOLD must still refuse,
 * loudly and by name: a genuinely computed specifier is a BUILD error
 * (SC2012), asserted below.
 *
 * The named-constant idiom is no longer one of those. It used to be: the
 * fold worked but the CHECKER left the awaited value `any`, and under
 * `any` none of the type-directed machinery fired, so a folded constant
 * would have reached a namespace whose members had no value behind them.
 * There is no type-directed machinery left to miss — the exports are real
 * values (tests/fixtures/sqlite-value measures the whole widened path
 * cell for cell) and `any` and `unknown` reach the same object — so the
 * FOLD is the guard now and the constant form opens a database. Which is
 * what zapo's store-sqlite writes: `const BETTER_SQLITE3_MODULE =
 * 'better-sqlite3'` at connection.ts:45, imported at :300, whose
 * rejection its own catch arm reported as `optional dependency
 * "better-sqlite3" is not installed` — a package-manager instruction for
 * a package the binary already contained.
 *
 * The oracle is RECORDED, for sqlite.test.ts's reason (the gate needs no
 * native dependency installed in this repo) and re-checked against a live
 * addon whenever one resolves — reported, never passed quietly, when it
 * cannot.
 *
 * PROVENANCE of the recording: re-verified line for line against a live
 * better-sqlite3 13.0.3 under Node v25.9.0 on 2026-08-26. Note for
 * whoever re-records it: `ns.keys` is NODE-VERSION dependent. The same
 * installed 13.0.3 answers `SqliteError,default,module.exports` under
 * v25.9.0 and `SqliteError,default` under v22.18.0 — the `module.exports`
 * alias key is newer interop, not a property of the package. Record under
 * the Node this repository GATES under, or this cell reads as a
 * regression that is really an oracle swap. (13.0.3 ships Node-API
 * prebuilds and loads on both; the ABI-locked NODE_MODULE_VERSION 127
 * story belongs to node-gyp builds from source, not to this package.)
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/fixtures/sqlite-dynimport");
const valueFixtureDir = join(repoRoot, "tests/fixtures/sqlite-value");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

interface Run {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function run(cmd: string, args: string[], cwd: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`sqlite-dynimport fixture timed out\nstderr:\n${err}`));
    }, 180_000);
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (err += c.toString("utf8")));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) {
        reject(new Error(`sqlite-dynimport fixture died to ${signal}\nstdout:\n${out}\nstderr:\n${err}`));
        return;
      }
      resolve({ stdout: out, stderr: err, exitCode: code ?? 0 });
    });
  });
}

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    module: "nodenext",
    moduleResolution: "nodenext",
    target: "es2022",
    lib: ["es2023"],
    types: ["node"],
  },
  include: ["*.ts"],
});

/** What makes `import("better-sqlite3")` resolve at build time: the package installed beside the source. An `import()` of a package that
 * is not installed rejects with Node's ERR_MODULE_NOT_FOUND, served or not. A bare manifest is enough, the runtime serves the package. */
function installStub(dir: string): void {
  const pkg = join(dir, "node_modules/better-sqlite3");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "better-sqlite3", version: "99.0.0" }));
}

/** The fixture's source in a directory of its own, with the package installed. */
function withInstalled(from: string, name: string): string {
  const dir = join(workDir, `src-${name}`);
  mkdirSync(dir, { recursive: true });
  for (const file of ["main.ts", "tsconfig.json"]) writeFileSync(join(dir, file), readFileSync(join(from, file)));
  installStub(dir);
  return join(dir, "main.ts");
}

/** A directory holding an installed better-sqlite3 whose ONLY export
 * throws. Node loads it; a correctly-routed static binary never sees it. */
function plantDecoy(dir: string): void {
  const pkg = join(dir, "node_modules/better-sqlite3");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(
    join(pkg, "package.json"),
    JSON.stringify({ name: "better-sqlite3", version: "99.0.0", main: "index.js" }),
  );
  writeFileSync(
    join(pkg, "index.js"),
    "module.exports = function Decoy() { throw new Error('DECOY WAS LOADED'); };\n",
  );
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "commonjs" }));
}

let workDir = "";
let golden: string[] = [];
let live: string | null = null;
let liveWhy = "";
let valueGolden: string[] = [];
let valueLive: string | null = null;

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), "scriptc-sqlite-dyn-"));
  writeFileSync(join(workDir, "tsconfig.json"), TSCONFIG);
  valueGolden = readFileSync(join(valueFixtureDir, "node-answers.txt"), "utf8").split("\n");
  golden = readFileSync(join(fixtureDir, "node-answers.txt"), "utf8").split("\n");
  try {
    const { createRequire } = await import("node:module");
    const require = createRequire(join(repoRoot, "package.json"));
    require.resolve("better-sqlite3");
    const liveDir = join(workDir, "live");
    mkdirSync(liveDir, { recursive: true });
    writeFileSync(join(liveDir, "package.json"), JSON.stringify({ type: "module" }));
    const r = await run(
      process.execPath,
      ["--experimental-strip-types", "--no-warnings", join(fixtureDir, "main.ts"), join(liveDir, "live.db")],
      liveDir,
    );
    if (r.exitCode === 0) live = r.stdout;
    else liveWhy = `the addon is installed but the fixture exited ${r.exitCode}: ${r.stderr.slice(0, 400)}`;
    const rv = await run(
      process.execPath,
      ["--experimental-strip-types", "--no-warnings", join(valueFixtureDir, "main.ts")],
      liveDir,
    );
    if (rv.exitCode === 0) valueLive = rv.stdout;
  } catch (e) {
    liveWhy = `better-sqlite3 is not loadable here (${(e as Error).message.split("\n")[0]})`;
  }
}, 600_000);

describe("better-sqlite3 through a dynamic import", () => {
  test("the instrument can say 'no difference' AND can fail", () => {
    // Without this, a comparison that is structurally inert reads exactly
    // like a comparison that passed.
    const nonEmpty = golden.filter((l) => l !== "");
    expect(nonEmpty.length).toBeGreaterThanOrEqual(24);
    expect(nonEmpty.at(-1)).toBe("END done");
    expect(nonEmpty[0]).toBe("ns.typeof object");
    // The four namespace-object cells specifically: they are the ones an
    // empty stand-in passes half of, so a fixture edited down to the
    // driver would look green while the seam went unmeasured.
    expect(nonEmpty).toContain("ns.keys SqliteError,default,module.exports");
    expect(nonEmpty).toContain("ns.json {}");
    expect(nonEmpty).toContain("ns.hasDefault true");
    expect(nonEmpty).toContain("ns.hasInherited false");
    // ...and the three that the four above CANNOT distinguish: an
    // undefined-valued stand-in passes all four and answers "undefined"
    // here, which is the arm the standard optional-driver probe
    // (`typeof candidate === 'function'`) reads as "no driver".
    expect(nonEmpty).toContain("ns.typeof.default function");
    expect(nonEmpty).toContain("ns.typeof.SqliteError function");
    // The negative control for those two: a key the namespace does NOT
    // have must still answer "undefined", or the stand-in is answering
    // "function" to everything and proves nothing.
    expect(nonEmpty).toContain("ns.typeof.absent undefined");
    // ...and armed: the same comparison, against one mutated cell.
    const mutated = [...golden];
    mutated[0] = "ns.typeof function";
    expect(mutated).not.toEqual(golden);
    expect(golden).toEqual([...golden]);
  });

  test("the recording still matches a live better-sqlite3, where one can load", () => {
    if (live === null) {
      console.warn(`[sqlite-dynimport] the live-oracle self-check did NOT run — ${liveWhy}`);
      expect(liveWhy).not.toBe("");
      return;
    }
    expect(live.split("\n")).toEqual(golden);
  });

  for (const backend of ["c", "llvm"] as const) {
    test(
      `${backend}: every cell matches better-sqlite3, and the decoy is never loaded`,
      async () => {
        const outDir = join(workDir, `run-${backend}`);
        mkdirSync(outDir, { recursive: true });
        const built = await compile(withInstalled(fixtureDir, `run-${backend}`), {
          outPath: join(outDir, exeName("program")),
          outDir,
          backend,
          sanitize,
        });
        expect(
          built.ok,
          `the dynamic-import fixture must COMPILE on ${backend}:\n` +
            (built.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`).join("\n"),
        ).toBe(true);

        // The decoy goes in the RUN directory, so the only thing that can
        // route this program is what the compiler baked in.
        plantDecoy(outDir);
        // Armed: prove the decoy is loadable here before concluding
        // anything from the fact that it was not loaded.
        const decoyProbe = await run(
          process.execPath,
          [
            "-e",
            "try { new (require('better-sqlite3'))(':memory:'); console.log('NO THROW'); }" +
              " catch (e) { console.log('THREW ' + e.message); }",
          ],
          outDir,
        );
        expect(
          decoyProbe.stdout.trim(),
          "the decoy control is INERT — Node did not load the planted package, so 'the binary did not load it' proves nothing",
        ).toBe("THREW DECOY WAS LOADED");

        const native = await run(built.binaryPath!, [join(outDir, "fixture.db")], outDir);
        const lines = native.stdout.split("\n");
        const keyOf = (l: string): string => l.split(" ")[0] ?? "";
        for (const line of golden) {
          const key = keyOf(line);
          if (key === "") continue;
          const mine = lines.find((l) => keyOf(l) === key);
          expect(mine, `${backend}: '${key}' never ran (better-sqlite3 answered: ${line})`).toBeDefined();
          expect(mine, `${backend}: '${key}' differs from better-sqlite3`).toBe(line);
        }
        expect(native.stdout.split("\n")).toEqual(golden);
        expect(native.exitCode).toBe(0);
        // The database it wrote is a real SQLite file, not a lookalike.
        expect(readFileSync(join(outDir, "fixture.db")).subarray(0, 15).toString("latin1")).toBe(
          "SQLite format 3",
        );
      },
      900_000,
    );
  }
});


describe("better-sqlite3 as VALUES: the widened namespace", () => {
  // The other fixture keeps the namespace's TYPE from the import to the
  // construction, which is the half the type-directed lowering serves.
  // This one widens it FIRST — the shape every optional-driver loader is
  // written in — so every answer below comes from the served value
  // surface, and a member that reads `undefined` where Node reads
  // `function` is exactly the silent wrong answer this fixture exists to
  // catch.
  test("the instrument can say 'no difference' AND can fail", () => {
    const nonEmpty = valueGolden.filter((l) => l !== "");
    expect(nonEmpty.length).toBeGreaterThanOrEqual(60);
    expect(nonEmpty.at(-1)).toBe("END done");
    // The cells that decide whether this is a value surface at all: Node
    // puts the five Database getters on the INSTANCE, so an
    // implementation that hid them behind the prototype (or made them
    // non-enumerable) answers `[]` and `{}` to these two.
    expect(nonEmpty).toContain("db.keys name,open,inTransaction,readonly,memory");
    expect(nonEmpty).toContain(
      'db.json {"name":":memory:","open":true,"inTransaction":false,"readonly":false,"memory":true}',
    );
    expect(nonEmpty).toContain("stmt.keys reader,readonly,source,database,busy");
    // ...the members with NO lowering, which must still be present, or
    // the standard `typeof candidate === 'function'` probe takes the
    // wrong arm at exit 0.
    expect(nonEmpty).toContain("db.typeof.transaction function");
    expect(nonEmpty).toContain("db.typeof.backup function");
    expect(nonEmpty).toContain("stmt.typeof.iterate function");
    // ...their negative controls: a name neither surface has must still
    // read undefined, or the surface is answering "function" to
    // everything and proves nothing.
    expect(nonEmpty).toContain("db.typeof.absent undefined");
    expect(nonEmpty).toContain("stmt.typeof.absent undefined");
    expect(nonEmpty).toContain("db.has.absent false");
    // ...and IDENTITY, which is where a value surface that rebuilt its
    // objects per call would diverge silently.
    expect(nonEmpty).toContain("db.exec.returnsThis true");
    expect(nonEmpty).toContain("stmt.pluck.returnsThis true");
    expect(nonEmpty).toContain("db.close.returnsThis true");
    expect(nonEmpty).toContain("ns.default.is.moduleExports true");
    // ...and the getters that CHANGE, which a data snapshot would miss.
    expect(nonEmpty).toContain("db.open true");
    expect(nonEmpty).toContain("db.open.afterClose false");
    // Armed: the same comparison, against one mutated cell.
    const mutated = [...valueGolden];
    mutated[0] = "ns.typeof function";
    expect(mutated).not.toEqual(valueGolden);
  });

  test("the recording still matches a live better-sqlite3, where one can load", () => {
    if (valueLive === null) {
      console.warn(`[sqlite-value] the live-oracle self-check did NOT run — ${liveWhy}`);
      expect(liveWhy).not.toBe("");
      return;
    }
    expect(valueLive.split("\n")).toEqual(valueGolden);
  });

  for (const backend of ["c", "llvm"] as const) {
    test(
      `${backend}: every value-surface cell matches better-sqlite3, and the decoy is never loaded`,
      async () => {
        const outDir = join(workDir, `value-${backend}`);
        mkdirSync(outDir, { recursive: true });
        const built = await compile(withInstalled(valueFixtureDir, `value-${backend}`), {
          outPath: join(outDir, exeName("program")),
          outDir,
          backend,
          sanitize,
        });
        expect(
          built.ok,
          `the value fixture must COMPILE on ${backend}:\n` +
            (built.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`).join("\n"),
        ).toBe(true);

        plantDecoy(outDir);
        const decoyProbe = await run(
          process.execPath,
          [
            "-e",
            "try { new (require('better-sqlite3'))(':memory:'); console.log('NO THROW'); }" +
              " catch (e) { console.log('THREW ' + e.message); }",
          ],
          outDir,
        );
        expect(
          decoyProbe.stdout.trim(),
          "the decoy control is INERT — Node did not load the planted package, so 'the binary did not load it' proves nothing",
        ).toBe("THREW DECOY WAS LOADED");

        const native = await run(built.binaryPath!, [], outDir);
        const lines = native.stdout.split("\n");
        const keyOf = (l: string): string => l.split(" ")[0] ?? "";
        for (const line of valueGolden) {
          const key = keyOf(line);
          if (key === "") continue;
          const mine = lines.find((l) => keyOf(l) === key);
          expect(mine, `${backend}: '${key}' never ran (better-sqlite3 answered: ${line})`).toBeDefined();
          expect(mine, `${backend}: '${key}' differs from better-sqlite3`).toBe(line);
        }
        expect(native.stdout.split("\n")).toEqual(valueGolden);
        expect(native.exitCode).toBe(0);
      },
      900_000,
    );
  }
});

describe("the link gate, through import()", () => {
  test(
    "the import costs the engine, and the construction costs a call site",
    async () => {
      const cases = {
        // The control is not "no import" — an `await` of anything costs
        // the async machinery. It is the same await, of the same shape of
        // value, with no package named.
        control:
          "async function main(): Promise<void> {\n" +
          "  const ns: unknown = await Promise.resolve(Object.create(null) as unknown);\n" +
          '  console.log("gate", typeof ns);\n}\nvoid main();\n',
        unused:
          "async function main(): Promise<void> {\n" +
          '  const ns = await import("better-sqlite3");\n' +
          '  console.log("gate", typeof ns);\n}\nvoid main();\n',
        used:
          "async function main(): Promise<void> {\n" +
          '  const ns = await import("better-sqlite3");\n' +
          '  const db = new ns.default(":memory:");\n' +
          '  console.log("gate", typeof ns);\n  db.close();\n}\nvoid main();\n',
      };
      const sizes: Record<string, number> = {};
      for (const [name, src] of Object.entries(cases)) {
        const dir = join(workDir, `gate-${name}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
        writeFileSync(join(dir, "main.ts"), src);
        installStub(dir);
        const built = await compile(join(dir, "main.ts"), {
          outPath: join(dir, exeName("program")),
          outDir: dir,
          backend: "c",
          sanitize,
        });
        expect(built.ok, `the ${name} gate program must compile`).toBe(true);
        sizes[name] = readFileSync(built.binaryPath!).length;
      }
      // WHAT MOVED, and why the old bound is gone. The namespace's three
      // exports were TRAP functions — three lifted zero-parameter fences,
      // 2,048 bytes, and not one byte of the engine, so an unconstructed
      // namespace was nearly free. They are REAL CALLABLES now
      // (scr_sqlite_value.c), and the value a widened namespace hands out
      // opens databases: the amalgamation is part of what
      // `import("better-sqlite3")` costs, whether or not this program's
      // text goes on to construct one. Node pays the same price at the
      // same place — the import loads the addon there too — and nothing
      // in the compiler can know that a namespace it has just handed out
      // will go unused.
      const nsCost = sizes["unused"]! - sizes["control"]!;
      expect(
        nsCost,
        "the namespace carries a working constructor, so the import costs the engine",
      ).toBeGreaterThan(600_000);
      // And the CONSTRUCTION is a call site, not a second engine: what
      // `new ns.default(":memory:")` adds over the bare import is the
      // site's own code. This is the half of the old gate that still
      // discriminates — a build that linked the amalgamation twice, or
      // that dragged the dynamic engine in behind the constructor, would
      // blow through it.
      const ctorCost = sizes["used"]! - sizes["unused"]!;
      expect(ctorCost, "constructing from the namespace must cost a call site, not an engine").toBeLessThan(
        65_536,
      );
      expect(sizes["used"]! - sizes["control"]!).toBeGreaterThan(600_000);
    },
    900_000,
  );
});

describe("the boundary: a specifier that should not route must refuse by name", () => {
  const build = async (
    name: string,
    src: string,
  ): Promise<{ ok: boolean; diags: string; binaryPath?: string }> => {
    const dir = join(workDir, `neg-${name}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "tsconfig.json"), TSCONFIG);
    writeFileSync(join(dir, "main.ts"), src);
    installStub(dir);
    const built = await compile(join(dir, "main.ts"), {
      outPath: join(dir, exeName("program")),
      outDir: dir,
      backend: "c",
      sanitize,
    });
    return {
      ok: built.ok,
      diags: (built.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`).join("\n"),
      ...(built.binaryPath !== undefined ? { binaryPath: built.binaryPath } : {}),
    };
  };

  test(
    "a computed specifier is a build error, not a route",
    async () => {
      const r = await build(
        "computed",
        "async function main(): Promise<void> {\n" +
          "  const name = process.argv[2] as string;\n" +
          "  const ns = await import(name);\n" +
          "  console.log(typeof ns);\n}\nvoid main();\n",
      );
      expect(r.ok, `a computed specifier must not compile:\n${r.diags}`).toBe(false);
      // SC1090, not SC2012: import() of a specifier with no static part names no file the build could compile, and says so with a hint at the
      // two shapes that do (a static prefix/suffix, or a static import). Node resolves it at run time; an AOT build has no graph to resolve it in,
      // so the refusal stays by design (docs: the module graph is a build-time artifact) -- only its code changed when import() became native.
      expect(r.diags).toMatch(/SC1090/);
    },
    900_000,
  );

  test(
    "the named-constant idiom ROUTES, and opens a database",
    async () => {
      // The idiom this used to refuse, in the optional-dependency
      // try/import shape it always appears in. What it asserted was
      // `REFUSED: ... STRING LITERAL`; what it asserts now is a row out
      // of a real database, because the reason for the refusal (a
      // namespace whose members had no value behind them under `any`)
      // does not exist any more.
      const r = await build(
        "const-spec",
        "const M = 'better-sqlite3';\n" +
          "async function main(): Promise<void> {\n" +
          "  let loaded: unknown;\n" +
          "  try {\n" +
          "    loaded = await import(M);\n" +
          "  } catch (e) {\n" +
          "    const x = e as NodeJS.ErrnoException;\n" +
          "    console.log('REFUSED:', x.message);\n" +
          "    return;\n" +
          "  }\n" +
          "  const bag = loaded as Record<string, unknown>;\n" +
          "  console.log('LOADED', typeof bag['default']);\n" +
          "  const D = bag['default'] as new (p: string) => { exec: (s: string) => unknown; prepare: (s: string) => { get: (...a: unknown[]) => unknown } };\n" +
          "  const db = new D(':memory:');\n" +
          "  db.exec('create table t(a)');\n" +
          "  db.exec('insert into t values(7)');\n" +
          "  const row = db.prepare('select a from t').get() as Record<string, unknown>;\n" +
          "  console.log('ROW', String(row['a']));\n" +
          "}\nvoid main();\n",
      );
      expect(r.ok, `the constant form must compile:\n${r.diags}`).toBe(true);
      const dir = join(workDir, "neg-const-spec");
      // Armed the same way the fixture runs are: a REAL better-sqlite3 is
      // planted in the run directory whose only export throws, and it is
      // proved loadable, so "the binary did not load it" is evidence.
      plantDecoy(dir);
      const decoyProbe = await run(
        process.execPath,
        [
          "-e",
          "try { new (require('better-sqlite3'))(':memory:'); console.log('NO THROW'); }" +
            " catch (e) { console.log('THREW ' + e.message); }",
        ],
        dir,
      );
      expect(
        decoyProbe.stdout.trim(),
        "the decoy control is INERT — Node did not load the planted package",
      ).toBe("THREW DECOY WAS LOADED");
      const out = await run(r.binaryPath!, [], dir);
      expect(out.stdout).not.toContain("REFUSED:");
      expect(out.stdout).toContain("LOADED function");
      expect(out.stdout).toContain("ROW 7");
      expect(out.exitCode).toBe(0);
    },
    900_000,
  );

  test(
    "the namespace's default as a VALUE is refused, exactly as it is off a static namespace import",
    async () => {
      const dynamic = await build(
        "default-value-dyn",
        "async function main(): Promise<void> {\n" +
          '  const ns = await import("better-sqlite3");\n' +
          "  const D = ns.default;\n" +
          "  console.log(typeof D);\n}\nvoid main();\n",
      );
      const staticNs = await build(
        "default-value-static",
        'import * as ns from "better-sqlite3";\n' + "const D = ns.default;\nconsole.log(typeof D);\n",
      );
      expect(dynamic.ok, `aliasing the namespace's default must refuse:\n${dynamic.diags}`).toBe(false);
      expect(staticNs.ok).toBe(false);
      expect(dynamic.diags).toMatch(/SC2020/);
      // The same refusal, not a different one: the two spellings of the
      // same namespace must not have two boundaries.
      expect(dynamic.diags).toMatch(/typeof import\("better-sqlite3"\)\.default/);
      expect(staticNs.diags).toMatch(/typeof import\("better-sqlite3"\)\.default/);
    },
    900_000,
  );

  test(
    "an installed package the runtime does not serve is compiled from its own source",
    async () => {
      const pkg = join(workDir, "neg-unserved/node_modules/notserved");
      mkdirSync(pkg, { recursive: true });
      writeFileSync(
        join(pkg, "package.json"),
        JSON.stringify({ name: "notserved", version: "1.0.0", type: "module", exports: "./index.js", types: "index.d.ts" }),
      );
      writeFileSync(join(pkg, "index.js"), "export function hello() {\n  return 41 + 1;\n}\n");
      writeFileSync(join(pkg, "index.d.ts"), "export declare function hello(): number;\n");
      // The lockfile the compiled package is checked against.
      const lock = (version: string): void =>
        writeFileSync(
          join(workDir, "neg-unserved/package-lock.json"),
          JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/notserved": { version, integrity: "sha512-AAAA" } } }),
        );
      lock("1.0.0");
      const r = await build(
        "unserved",
        "const NAME = 'notserved';\n" +
          "const GONE = 'notinstalled-anywhere';\n" +
          "async function main(): Promise<void> {\n" +
          "  const ns = (await import(NAME)) as { hello: () => number };\n" +
          "  console.log('LOADED', ns.hello());\n" +
          "  try {\n" +
          "    await import(GONE);\n" +
          "  } catch (e) {\n" +
          "    const x = e as NodeJS.ErrnoException;\n" +
          "    console.log('MISSING', x.code, x.message.split(' imported from ')[0]);\n" +
          "  }\n}\nvoid main();\n",
      );
      expect(r.ok, `the installed-package form must compile:\n${r.diags}`).toBe(true);
      const out = await run(r.binaryPath!, [], join(workDir, "neg-unserved"));
      expect(out.stdout).toBe("LOADED 42\nMISSING ERR_MODULE_NOT_FOUND Cannot find package 'notinstalled-anywhere'\n");

      lock("2.0.0");
      const stale = await build(
        "unserved",
        "const NAME = 'notserved';\nasync function main(): Promise<void> {\n  await import(NAME);\n}\nvoid main();\n",
      );
      expect(stale.ok, "a version the lockfile does not lock must refuse the build").toBe(false);
      expect(stale.diags).toContain("locks notserved@2.0.0, notserved@1.0.0 is installed");
    },
    900_000,
  );
});
