/* `RequestInit` held as a VALUE, and the record that could not compile
 * without one — against Node v25.9.0, on both backends.
 *
 * WHY THIS FILE EXISTS. zapo's `WaFetchVersionOptions` carries
 * `readonly fetch?: typeof fetch`, and that member refused through two
 * names inside the ambient signature: `RequestInit` and `Request`. The
 * refusal landed on the DECLARATION, so `fetchSourceText`'s body was never
 * lowered at all — the compiler reported one diagnostic for a function
 * whose forty statements it had not looked at. Two earlier blocks refused
 * to map the two types alone, and they were right: the record would have
 * compiled and the hidden statements would have surfaced as new refusals.
 * This file is the other half of that trade — it proves the body those
 * types unlock is CORRECT, not merely lowered.
 *
 * WHY THE CASES ARE THE CASES. A refusal is loud. The ways a request
 * assembled through a VALUE can be silently wrong are not, and each one
 * is a cell here, compared against Node rather than against a
 * hand-written expectation:
 *
 *   an option DROPPED because the init was a value, not a literal
 *       every option written through a value and read back off /echo,
 *       which reports the method, the body and the headers the server SAW
 *   an init CONSUMED by the first request it is used in
 *       the same init sent twice; a captured init called twice
 *   the value form and the literal form describing DIFFERENT requests
 *       both spellings of one request, string-compared to each other
 *   an INJECTED fetch not called, the real network used instead
 *       the whole point of the `fetch` option: a stub that rewrites the
 *       URL, with a call counter, so a silently-real fetch would answer
 *       the wrong path AND leave the counter at zero
 *   a signal that rides an init VALUE and never aborts
 *       an already-aborted signal, and one aborted mid-flight against a
 *       five-second route
 *   `f === fetch` answering false because the value was ADAPTED
 *       identity of the ambient global, of an alias, and of the field a
 *       record stores it in
 *
 * The port is SUBSTITUTED into the fixture source before compiling: a
 * static build has no runtime string it could assemble a URL literal
 * from, and the compared program must be byte-identical in both lanes.
 * Node runs the same generated file.
 *
 * BOTH BACKENDS, because the LLVM lane keeps its own bookkeeping and has
 * shipped wrong while the C twin was green. Every lib entry this feature
 * added (fetch.initNew*, goInit, goInitOpt, goUnion, goUnionInit,
 * goValue) has a hand-written row on each side.
 *
 * THE SELF-TEST. The differential above only proves what COMPILES answers
 * right; the boundary block below proves the fences are still fences. A
 * widening that swallowed the member reads, the Request constructor or an
 * unhonoured init option would leave every differential cell green — the
 * boundary rows are the only thing that would fail.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const repoRoot = join(import.meta.dirname, "../..");
const fixtureDir = join(repoRoot, "tests/fixtures/request-init");
/** The origin process is fetch-static's: one http leg is all this file
 * needs, and a second copy of that server would be a second thing to keep
 * in step with Node's framing. */
const originScript = join(repoRoot, "tests/fixtures/fetch-static/origin.mjs");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

function startOrigin(): Promise<{ proc: ReturnType<typeof spawn>; http: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [originScript], { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error(`request-init origin never reported PORTS\nstderr:\n${err}`));
    }, 30_000);
    proc.stderr?.on("data", (c: Buffer) => {
      err += c.toString("utf8");
      const m = /PORTS (\d+) (\d+) (\d+)/.exec(err);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, http: `http://127.0.0.1:${m[1]}` });
      }
    });
    proc.on("error", reject);
  });
}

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
      reject(new Error(`request-init fixture timed out\nstderr:\n${err}`));
    }, 180_000);
    child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (err += c.toString("utf8")));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) {
        reject(new Error(`request-init fixture died to ${signal}\nstdout:\n${out}\nstderr:\n${err}`));
        return;
      }
      resolve({ stdout: out, stderr: err, exitCode: code ?? 0 });
    });
  });
}

let origin: { proc: ReturnType<typeof spawn>; http: string } | null = null;
let workDir = "";
/** Node's answers — the ONLY expectation in the differential below. */
let nodeRun: Run | null = null;

function tsconfig(): string {
  return JSON.stringify({
    compilerOptions: {
      strict: true,
      module: "nodenext",
      moduleResolution: "nodenext",
      target: "es2022",
      lib: ["es2023", "dom"],
    },
    include: ["*.ts"],
  });
}

/** Stages one source in its own directory under workDir. */
function stage(name: string, src: string): string {
  const dir = join(workDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "main.ts"), src, "utf8");
  writeFileSync(join(dir, "tsconfig.json"), tsconfig());
  return dir;
}

async function refusalCodes(name: string, src: string): Promise<string[]> {
  const dir = stage(name, src);
  const built = await compile(join(dir, "main.ts"), {
    outPath: join(dir, exeName("program")),
    outDir: dir,
    backend: "c",
  });
  if (built.ok) return [];
  return (built.diagnostics ?? []).map((d) => d.code);
}

/* ZAPO'S OWN LANE. The temp directory above has no node_modules, so it
 * compiles against the SHIPPED FALLBACK declarations — and the fallback's
 * `fetch` is `(input: string | URL, init?: RequestInit)`, with a
 * four-member RequestInit and no `Request` at all. That is a real lane and
 * the differential above deliberately runs in it; but two of the boundary
 * rows below are about surface the fallback never declares, and there they
 * would be asserting tsc's "Cannot find name" rather than this compiler's
 * fence. Those rows stage into the vendored @types/node fixture, the lane
 * zapo compiles in — node-types-divergence.test.ts's pattern, and the same
 * reason that fixture exists. */
const nodeLaneDir = join(repoRoot, "tests/fixtures/node-types/.requestinit");

function stageNodeLane(name: string, src: string): string {
  const dir = join(nodeLaneDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "main.ts"), src, "utf8");
  return dir;
}

async function nodeLaneBuild(
  dir: string,
): Promise<{ ok: boolean; diags: { code: string; message: string; hint?: string }[] }> {
  const built = await compile(join(dir, "main.ts"), {
    outPath: join(dir, exeName("program")),
    outDir: dir,
    backend: "c",
  });
  return {
    ok: built.ok,
    diags: (built.diagnostics ?? []).map((d) => ({ code: d.code, message: d.message, hint: d.hint })),
  };
}


beforeAll(async () => {
  origin = await startOrigin();
  // NOT under node_modules: Node refuses to strip types from a file
  // inside one, so the Node lane would exit 1 with an EMPTY stdout and
  // the whole comparison would then be against nothing.
  workDir = mkdtempSync(join(tmpdir(), "scriptc-request-init-"));
  const src = readFileSync(join(fixtureDir, "client.tmpl.ts"), "utf8").replaceAll(
    "__HTTP__",
    origin.http,
  );
  mkdirSync(join(workDir, "diff"), { recursive: true });
  writeFileSync(join(workDir, "diff", "main.ts"), src, "utf8");
  writeFileSync(join(workDir, "diff", "tsconfig.json"), tsconfig());
  nodeRun = await run(process.execPath, [join(workDir, "diff", "main.ts")], join(workDir, "diff"));
}, 600_000);

afterAll(() => {
  origin?.proc.kill();
});

describe("a RequestInit value, against Node", () => {
  test("Node's own answers are the baseline, and they are complete", () => {
    expect(nodeRun, "the Node lane did not run").not.toBeNull();
    expect(nodeRun!.exitCode, `Node lane failed:\n${nodeRun!.stdout}\n${nodeRun!.stderr}`).toBe(0);
    // The last line the fixture prints. Without this the whole file could
    // pass on two lanes that BOTH stopped after case one.
    expect(nodeRun!.stdout.trimEnd().split("\n").at(-1)).toBe("END done");
    // A floor on the matrix: a fixture edited down to nothing must fail
    // here rather than report a green three-cell comparison.
    expect(nodeRun!.stdout.trimEnd().split("\n").length).toBeGreaterThanOrEqual(24);
    // And the injected-fetch cell must show the stub was REALLY called — a
    // `0` there would mean the differential compared two programs that
    // both used the real network.
    expect(nodeRun!.stdout).toMatch(/\nrecord-injected 1 /);
  });

  for (const backend of ["c", "llvm"] as const) {
    test(
      `${backend}: every cell matches Node`,
      async () => {
        const outDir = join(workDir, `diff-${backend}`);
        mkdirSync(outDir, { recursive: true });
        const built = await compile(join(workDir, "diff", "main.ts"), {
          outPath: join(outDir, exeName("program")),
          outDir,
          backend,
          sanitize,
        });
        expect(
          built.ok,
          "the RequestInit fixture must COMPILE — a refusal here is the row this file exists to keep closed:\n" +
            (built.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`).join("\n"),
        ).toBe(true);
        const native = await run(built.binaryPath!, [], outDir);
        // Cell by cell before the whole-stream compare, so a failure names
        // the case rather than dumping the whole output.
        const nodeLines = nodeRun!.stdout.split("\n");
        const nativeLines = native.stdout.split("\n");
        const keyOf = (l: string): string => l.split(" ")[0] ?? "";
        for (const line of nodeLines) {
          const key = keyOf(line);
          if (key === "") continue;
          const mine = nativeLines.find((l) => keyOf(l) === key);
          expect(mine, `${backend}: '${key}' never ran (Node answered: ${line})`).toBeDefined();
          expect(mine, `${backend}: '${key}' differs from Node`).toBe(line);
        }
        expect(native.stdout).toBe(nodeRun!.stdout);
        expect(native.exitCode).toBe(nodeRun!.exitCode);
      },
      900_000,
    );
  }
});

describe("the SECOND statement the blocked declaration was hiding", () => {
  // `WaFetchLatestMobileVersionOptions` extends the record that refused, so
  // `fetchLatestWaMobileVersion` never lowered EITHER — and it carries a
  // statement of its own that nothing had ever priced:
  // `versionPattern.lastIndex = 0` (wa-version-fetcher.ts:220). It surfaced
  // the moment the record compiled, took zapo from three tagged refusals
  // to four, and is the exact shape every previous estimate of this row
  // missed. It is here because a row that closes while the census grows is
  // the failure this whole subject has already produced twice.
  //
  // lastIndex is real state on the regex object now (scr_regex_run): the
  // reset is a store, and any other value is stored and read back too.
  test(
    "a lastIndex reset behaves exactly as Node's does, on both lanes",
    async () => {
      const src = [
        "const DEFAULT = /\\b(2(?:\\.\\d{1,4}){3})\\b/",
        "function pick(p: RegExp | undefined, body: string): string {",
        "  const re = p ?? DEFAULT",
        "  re.lastIndex = 0",
        "  const m = re.exec(body)",
        "  return m === null || m[1] === undefined ? 'none' : m[1]",
        "}",
        "console.log(pick(undefined, 'x 2.26.1.4 y'))",
        "console.log(pick(/(\\d+)-(\\d+)/, 'ab 12-34 cd'))",
        "console.log(pick(undefined, 'nothing here'))",
        "",
      ].join("\n");
      for (const backend of ["c", "llvm"] as const) {
        const dir = stage(`lastindex-${backend}`, src);
        const built = await compile(join(dir, "main.ts"), {
          outPath: join(dir, exeName("program")),
          outDir: dir,
          backend,
        });
        expect(
          built.ok,
          `${backend}: the lastIndex reset must compile:\n` +
            (built.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`).join("\n"),
        ).toBe(true);
        const mine = await run(built.binaryPath!, [], dir);
        const node = await run(process.execPath, [join(dir, "main.ts")], dir);
        expect(node.stdout.trim().split("\n")).toEqual(["2.26.1.4", "12", "none"]);
        expect(mine.stdout, `${backend}: differs from Node`).toBe(node.stdout);
        expect(mine.exitCode).toBe(node.exitCode);
      }
    },
    900_000,
  );

  test(
    "writing a NON-zero lastIndex and reading it behave exactly as Node's do, on both lanes",
    async () => {
      const src = [
        "function f(): string {",
        "  const r = /a(\\d)/g",
        "  r.lastIndex = 5",
        "  const a = String(r.lastIndex)",
        "  const m = r.exec('a1 a2 a3')",
        "  const b = m === null ? 'null' : m[0]",
        "  r.lastIndex = 3",
        "  const c = r.exec('a1 a2 a3')",
        "  return a + '|' + b + '|' + (c === null ? 'null' : c[0] + '@' + c.index + '/' + r.lastIndex)",
        "}",
        "console.log(f())",
        "",
      ].join("\n");
      for (const backend of ["c", "llvm"] as const) {
        const dir = stage(`lastindex-nonzero-${backend}`, src);
        const built = await compile(join(dir, "main.ts"), {
          outPath: join(dir, exeName("program")),
          outDir: dir,
          backend,
        });
        expect(
          built.ok,
          `${backend}: the lastIndex write must compile:\n` +
            (built.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`).join("\n"),
        ).toBe(true);
        const mine = await run(built.binaryPath!, [], dir);
        const node = await run(process.execPath, [join(dir, "main.ts")], dir);
        expect(node.stdout.trim()).toBe("5|a3|a2@3/5");
        expect(mine.stdout, `${backend}: differs from Node`).toBe(node.stdout);
      }
    },
    900_000,
  );
});

describe("the collector, measured rather than argued", () => {
  test(
    "the audited fixture leaks nothing, and the audit really ran",
    async () => {
      // A ScrFetchInit is cycle-headered and owns a signal, a string, a
      // string array and a byte array, so it is audited rather than
      // reasoned about. THE AUDIT SILENCES ITSELF when a fiber never
      // resumes ("RC audit skipped: N fiber(s) never resumed" returns
      // BEFORE auditing), so a clean stderr proves nothing on its own —
      // the abandoned-fiber CONTROL below is what makes this a measurement.
      //
      // It found a leak, and not in this feature:
      // `scr_fetch_headers_from_dyn` dropped the +1 that
      // `scr_dyn_arr_at` gives it, leaking one ScrDyn and its ScrStr per
      // header key on the RECORD-VALUE header form. It was on main, under
      // the literal spelling too, and only a row like this one sees it.
      const prev = process.env["SCRIPTC_RC_AUDIT"];
      process.env["SCRIPTC_RC_AUDIT"] = "1";
      try {
        const dir = stage(
          "audited",
          [
            "async function main(): Promise<void> {",
            "  const hs: Record<string, string> = { 'X-Test': 'rec', 'content-type': 'text/plain' }",
            "  const init: RequestInit = { method: 'POST', headers: hs, body: 'q' }",
            `  const r = await fetch('${origin!.http}/echo', init)`,
            "  console.log((await r.text()).length > 0)",
            "  const c = new AbortController()",
            "  const i2: RequestInit = { signal: c.signal }",
            `  const r2 = await fetch('${origin!.http}/ok', i2)`,
            "  console.log((await r2.text()).length > 0)",
            "}",
            "void main()",
            "",
          ].join("\n"),
        );
        const built = await compile(join(dir, "main.ts"), {
          outPath: join(dir, exeName("program")),
          outDir: dir,
          backend: "c",
        });
        expect(
          built.ok,
          "the audited fixture must compile:\n" +
            (built.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`).join("\n"),
        ).toBe(true);
        // The define LANDED: an audit that was never compiled in is a
        // silent pass, and `SCTRAP lines(0)` on an untraced binary is the
        // same class of non-result.
        expect(
          readFileSync(built.binaryPath!).includes(Buffer.from("scriptc RC audit")),
          "the binary must carry the audit — otherwise a clean stderr is a DID-NOT-RUN",
        ).toBe(true);
        const audited = await run(built.binaryPath!, [], dir);
        expect(audited.stderr, "the audit must report nothing live at exit").toBe("");
        expect(audited.exitCode).toBe(0);

        // THE CONTROL. Same build settings, a fiber that never resumes:
        // the audit must SAY it skipped. Without this the row above cannot
        // tell "audited and clean" from "skipped before auditing".
        const cdir = stage(
          "audit-control",
          [
            "function never(): Promise<number> { return new Promise<number>(() => {}) }",
            "async function f(): Promise<void> { await never(); console.log('unreachable') }",
            "void f()",
            "console.log('done')",
            "",
          ].join("\n"),
        );
        const cbuilt = await compile(join(cdir, "main.ts"), {
          outPath: join(cdir, exeName("program")),
          outDir: cdir,
          backend: "c",
          /* keepC IS A NO-OP TODAY, AND IS KEPT ANYWAY. CompileOptions has
           * no such field and nothing in packages/compiler/src reads it. The
           * emitted C really is on disk afterwards, but only because compile()
           * NEVER deletes the program TU -- `--no-keep-c` is a CLI-level
           * concern. The retention is a DEFAULT, not a guarantee this call
           * requested. Kept for consistency with the two siblings that
           * spell it identically (stackless-values.test.ts:384,
           * stackless-rc-balance.test.ts:154); dropping it from this one
           * alone would make three tests that do the same thing look
           * different for no reason. The existence check below is what turns
           * the false belief into a named failure instead of a bare ENOENT. */
          keepC: true,
        });
        expect(cbuilt.ok, "the abandoned-fiber control must compile").toBe(true);
        const control = await run(cbuilt.binaryPath!, [], cdir);

        /* THE CONTROL IS KNOB-AWARE, AND THE REASON MATTERS MORE THAN THE FIX.
         *
         * What this control buys: the audited row above asserts an EMPTY
         * stderr, and the audit silences itself when a fiber never resumes --
         * `if (scr_abandoned_fibers > 0)` in scr_console.c prints "skipped"
         * and returns BEFORE auditing anything. So a clean stderr could be a
         * did-not-run, and this control exists to show the skip path is live,
         * which is what makes the silence above mean "ran and found nothing".
         *
         * WITH THE KNOB ON THAT PATH IS UNREACHABLE BY CONSTRUCTION. `f`
         * becomes a state machine, there is no fiber to abandon,
         * scr_abandoned_fibers can never exceed zero, and the audit cannot
         * skip. Demanding the skip message is demanding evidence of a branch
         * the lane has deleted: it cannot pass at ANY revision, and that is
         * not a defect in the lane.
         *
         * The guarantee is the same on both lanes and reached differently,
         * which is what the two arms say:
         *   fiber lane -- the skip is OBSERVED, so silence is meaningful.
         *   stackless  -- the skip is IMPOSSIBLE, so silence is meaningful
         *                 for a stronger reason: no branch could produce it.
         *
         * CONVERGENCE: this split disappears if the runtime ever gains an
         * abandoned-COROUTINE counter feeding the same skip. Both arms would
         * observe again and this collapses back to one assertion. Until then
         * the asymmetry is correct, not a gap.
         *
         * Derived from the ARTIFACT, not the environment: the control's own
         * emitted C says whether `f` converted. Reading SCRIPTC_STACKLESS here
         * would assert what we asked for instead of what we got. */
        /* ASSERT THE RETENTION RATHER THAN ASSUMING IT. This read is the
         * only thing standing between the knob-aware branch below and a
         * bare ENOENT, and what keeps the file there is the DEFAULT
         * described above -- not the keepC we passed, which nothing reads.
         * If this check ever fails, the default changed: compile() started
         * deleting the program TU. The fix then is to find the real
         * retention switch and pass it in all three tests, NOT to delete
         * this read -- and the same break would hit stackless-values and
         * stackless-rc-balance, which read the emitted C the same way. */
        const controlCPath = join(cdir, "main.c");
        expect(
          existsSync(controlCPath),
          `the emitted C (${controlCPath}) must still be on disk -- compile() retains the ` +
            "program TU by DEFAULT and the keepC above is a no-op, so a miss here means the " +
            "default changed, not that this test wants the file deleted",
        ).toBe(true);
        const controlC = readFileSync(controlCPath, "utf8");
        const fIsCoroutine = controlC.includes("sc_cr_f(");
        if (!fIsCoroutine) {
          expect(
            control.stderr,
            "the fiber lane must show the audit SKIPPING -- if it is silent too, the " +
              "audited row above proves nothing",
          ).toContain("never resumed");
        } else {
          expect(
            control.stderr,
            "on the stackless lane there is no fiber to abandon, so the audit must NOT " +
              "report a skip -- if it does, something still created a fiber and the " +
              "reasoning behind the audited row above no longer holds",
          ).not.toContain("never resumed");
        }
      } finally {
        if (prev === undefined) delete process.env["SCRIPTC_RC_AUDIT"];
        else process.env["SCRIPTC_RC_AUDIT"] = prev;
      }
    },
    900_000,
  );
});

describe("the boundary a RequestInit value stops at", () => {
  test(
    "no member of a RequestInit value reads back",
    async () => {
      // NOT an omission. The value holds the FOLDED request head — header
      // names already lowercased and flattened into the wire list, a
      // string body already utf8-encoded — so `init.headers` would answer
      // a string array where the program wrote a record. A read that
      // answers something other than what was written is the failure this
      // whole slice is built to avoid.
      const codes = await refusalCodes(
        "read-member",
        "const i: RequestInit = { method: 'GET' }\nconsole.log(String(i.method))\n",
      );
      expect(codes.length, "a RequestInit member read must refuse").toBeGreaterThan(0);
      expect(codes).toContain("SC2020");
    },
    900_000,
  );

  test(
    "the undici dispatcher is HONOURED where its shape proves a callable dispatch, and refused where it does not",
    async () => {
      // THIS ROW HAS CHANGED SIDES, and the pair below is why it is not
      // simply deleted. zapo's own line used to be the one refusal left in
      // this file; it is implemented now (scr_fetch_dispatch.c, and
      // tests/harness/fetch-dispatcher.test.ts proves the behaviour
      // against Node on both backends). What this file still owns is the
      // BOUNDARY: exactly which shapes reach that implementation.
      //
      // zapo's spelling, narrowed by an `if`, must COMPILE.
      const okDir = stage(
        "dispatcher-write",
        "declare const d: { dispatch: (a: unknown, b: unknown) => unknown } | undefined\n" +
          "const i: RequestInit = { method: 'GET' }\n" +
          "if (d) { ;(i as { dispatcher?: unknown }).dispatcher = d }\n" +
          "console.log('x')\n",
      );
      const ok = await compile(join(okDir, "main.ts"), {
        outPath: join(okDir, exeName("program")),
        outDir: okDir,
        backend: "c",
      });
      expect(
        ok.ok,
        "zapo's own dispatcher write must compile:\n" +
          (ok.diagnostics ?? []).map((d) => `${d.code}: ${d.message}`).join("\n"),
      ).toBe(true);

      // And an UNPROVED shape must still refuse BY NAME. The proof is not
      // a formality: `opts` and the handler are dyn objects the runtime
      // builds, the C signature the program's `dispatch` is called through
      // comes from its declared shape, and a closure called through the
      // wrong signature is undefined behaviour rather than a diagnosable
      // failure. A value typed `unknown` carries no proof it has a
      // `dispatch` at all.
      const badDir = stage(
        "dispatcher-write-unproved",
        "declare const d: unknown\n" +
          "const i: RequestInit = { method: 'GET' }\n" +
          ";(i as { dispatcher?: unknown }).dispatcher = d\n" +
          "console.log('x')\n",
      );
      const bad = await compile(join(badDir, "main.ts"), {
        outPath: join(badDir, exeName("program")),
        outDir: badDir,
        backend: "c",
      });
      expect(bad.ok, "an unproved dispatcher must refuse").toBe(false);
      const diags = bad.diagnostics ?? [];
      // The CODE alone is not the assertion. It used to answer SC1090
      // "assignment to non-variables", which named neither the value nor
      // the cause — and that message is why the row was filed under the
      // assignment-target family for three blocks running.
      expect(
        diags.some((d) => d.code === "SC2020" && d.message.includes("'RequestInit.dispatcher'")),
        `the refusal must NAME the member: ${diags.map((d) => `${d.code} ${d.message}`).join(" | ")}`,
      ).toBe(true);
      // And it must not send the reader to NODE_USE_ENV_PROXY: the island
      // fetch reads that variable, this one has no proxy path at all.
      expect(diags.map((d) => String(d.hint ?? "")).join(" ")).not.toContain("NODE_USE_ENV_PROXY");
      // The hint must say what the proof WANTED, which is the whole
      // difference between a fence and a dead end.
      expect(diags.map((d) => String(d.hint ?? "")).join(" ")).toContain("dispatch(");
    },
    900_000,
  );

  test(
    "constructing a Request still refuses — the type has no values",
    async () => {
      // `Request` maps as a TYPE so the ambient signature's input union
      // can, and NOTHING constructs one. If this row ever compiles, the
      // uninhabitable arm in scr_fetch_start_union stopped being
      // uninhabitable and its rejected-promise branch becomes reachable.
      const ctor = await nodeLaneBuild(
        stageNodeLane(
          "new-request",
          "const r = new Request('http://127.0.0.1:1/')\nconsole.log(String(r))\n",
        ),
      );
      expect(ctor.ok, "new Request must refuse").toBe(false);
      expect(ctor.diags.map((d) => d.code)).toContain("SC2020");
      const value = await nodeLaneBuild(
        stageNodeLane("request-value", "declare const q: Request\nconsole.log(String(q))\n"),
      );
      expect(value.ok, "a Request VALUE must refuse").toBe(false);
      expect(value.diags.map((d) => d.code)).toContain("SC2020");
    },
    900_000,
  );

  test(
    "an init option this runtime cannot honour refuses in the VALUE form too",
    async () => {
      // The literal at a call site already fenced these by name. The value
      // form walks the SAME keys through the same code, and this row is
      // what proves it rather than assuming it: a second walk that quietly
      // dropped `keepalive: true` would pass every differential cell
      // above, because none of them depends on a kept-alive socket.
      const built = await nodeLaneBuild(
        stageNodeLane(
          "unhonoured-option",
          "const i: RequestInit = { method: 'GET', keepalive: true }\nvoid i\n",
        ),
      );
      expect(built.ok, "an unlowered init option must refuse in a value").toBe(false);
      expect(
        built.diags.some((d) => d.code === "SC2020" && d.message.includes("'keepalive'")),
        `the refusal must NAME the option: ${built.diags.map((d) => `${d.code} ${d.message}`).join(" | ")}`,
      ).toBe(true);
    },
    900_000,
  );

  test(
    "a RequestInit value has no JSON surface and no string form",
    async () => {
      // Node stringifies a plain init object to its own keys; this value is
      // not that object. Answering `{}` or the folded form would both be
      // wrong, so both spellings refuse.
      const json = await refusalCodes(
        "init-json",
        "const i: RequestInit = { method: 'GET' }\nconsole.log(JSON.stringify(i))\n",
      );
      expect(json.length, "JSON.stringify of a RequestInit must refuse").toBeGreaterThan(0);
      const str = await refusalCodes(
        "init-string",
        "const i: RequestInit = { method: 'GET' }\nconsole.log(String(i))\n",
      );
      expect(str.length, "String() of a RequestInit must refuse").toBeGreaterThan(0);
    },
    900_000,
  );
});
