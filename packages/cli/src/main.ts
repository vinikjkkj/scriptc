#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { analyze, buildTargetPlatform, compile, compileC, compileKept, compileLibrary, buildRecorder, definedFunctionNames, layoutOrderFromProfile, layoutProfileTraffic, mergeLayoutOrder, parseLayoutOrder, ProvenanceRefusalError, renderAll, renderCoverageLines, resolveProvenanceSources, setProvenanceSources, keepFilePath, layoutLinkOrderingAvailable, layoutOrderWentStale, type UnitStore } from "@scriptc/compiler";
import { defaultExecutableName } from "./paths.js";
import { runProfiling, splitArgv, type ProfilingResult } from "./pgo.js";
import { answerFor, askToRun, firstHintFor, readPgoConfig, rememberAnswer, rememberTraining, sameTraining, savePgoConfig, type PgoConfig } from "./pgo-config.js";

const USAGE = `scriptc — TypeScript/JavaScript to native executables (experimental)

Usage:
  scriptc build <file.ts|.js> [options]     compile to a native executable
  scriptc run <file.ts|.js> [options]       compile and run
  scriptc coverage <file.ts|.js>            how much compiles statically, and why not
  scriptc coverage <file.ts|.js> --dynamic  what a --dynamic build compiles, and what still blocks it
  scriptc build --lib --profile <p.json>    library mode: compile the profile's entry
                                            module to a linkable static archive
                                            (<name>.lib.a) exporting the
                                            profile-declared C symbols; a profile
                                            with a sidecar section also gets the
                                            contract sidecar JSON beside the archive

Options:
  -o, --out <path>   output executable path (default: .scriptc/<name>)
      --backend <b>  code generator. llvm is the default and the output that
                     ships; c emits readable C for inspecting what the
                     compiler produced, and program behavior is identical
                     either way. A program outside the LLVM tier still
                     builds — the default lane emits C for it and a one-line
                     stderr note names the construct — while an explicit
                     --backend llvm fails with that construct named
      --from-c       treat input as a C (or .ll) file (toolchain plumbing/debugging)
      --from-kept    treat input as the \`<stem>.keep.json\` a build writes next to its kept
                     program TU, and re-run ONLY clang and the link from that directory
                     (split parts and link gates included), with whatever C flags the
                     environment gives (SCRIPTC_PROF_CFLAGS, SCRIPTC_OPT_LEVEL ...) and
                     --sanitize/--layout-profile. Anything that changes the emitted program
                     (--layout-order, --backend, an emission switch) needs a real build.
      --keep-c       keep the generated program TU next to the executable
                     (default; the .ll — or the .c under --backend=c or
                     when the build fell back)
      --no-keep-c    delete the generated program TU after compiling
      --emit-ir      also write the IR as JSON next to the executable
      --sanitize     build with ASan + runtime RC audit
      --layout-profile
                     build an INSTRUMENTED binary that records which functions run
                     (written to $SCR_LAYOUT_PROFILE_OUT at exit; SIGUSR1 starts a new
                     epoch, send it when startup is over). Feed the file to
                     \`scriptc layout-order <exe> <profile> -o order.txt\`.
      --layout-order <file>
                     write the program's functions in the order <file> lists
                     (steady set first, then other executed code, then startup-only;
                     names not listed go last, unknown names are ignored). Both
                     flags are off by default and change nothing unless passed.
                     A build also picks up \`<entry>.scriptc-order.txt\` beside the entry
                     by itself and prints one line saying so; --layout-order <file>
                     names another, --no-layout-order ignores the file. A file recorded
                     from an older version of the program never breaks the build or
                     changes behaviour (unknown names are ignored, new functions go
                     last); the build warns once when fewer than 60% of the 30 or more
                     program functions it lists still exist.
      --no-layout-order
                     do not pick up \`<entry>.scriptc-order.txt\` automatically
      --pgo          profile-guided layout in one command: an instrumented build, one
                     profiling run, the order file, and the final ordered binary.
                     Implied by --pgo-run, which is all it needs.
                     Writes \`<entry>.scriptc-order.txt\` (check it in) or the path
                     --layout-order-out names. Linux and macOS only.
                     An order-file edit later costs only the native compile and link when
                     the linker can apply it (GNU ld 2.43+, or ld.lld, which an ordered
                     build then links with); without either, or under zig cc, the TU is
                     ordered at emission instead: the same memory win, but every order
                     edit re-runs the frontend and lowering.
      --pgo-run "<cmd>"
                     the profiling run. WARNING: it EXECUTES the program you name; it
                     is never inferred and never run by a normal build. The command is
                     split into words (whitespace; 'single' and "double" quotes; a
                     backslash escapes the next character) and started WITHOUT a shell,
                     so pipes, redirections, globs and $VARIABLES are not interpreted:
                     name a shell yourself (--pgo-run "sh -c '...'") when you need one.
                     {bin} in any word is replaced by the instrumented binary, which
                     is also exported as $SCR_PGO_BIN for a driver that starts it. The
                     program must exit (or be terminated: SIGTERM keeps the profile).
                     The command has to DRIVE the program the way it is used: the order
                     records what ran, so a server that is only started and stopped
                     gains little. A run in which a listening program got no connection
                     writes no order file. An existing file is merged with the new run
                     (what this run missed follows, for up to three runs); delete it to
                     start over.
      --pgo-signal <regex>
                     optional: send the epoch signal (SIGUSR1) to the profiled program
                     when a line of the command's output first matches <regex> (where
                     startup is over and the real work begins). The order then puts what
                     ran after it first. The run fails if it never matches. Without it
                     the profiler counts in how many half-second windows each function
                     ran and puts the code that keeps running first.
      --pgo-no-signal
                     accepted and ignored: running without a signal is the default
      --pgo-timeout <seconds>
                     stop the profiling run after this long (default 120)
      --save         with --pgo-run: write that command into package.json once it has run, and remember it as allowed
      --pgo-train    run the training command package.json states ("scriptc": { "pgoRun": "<cmd>" }) even without a
                     terminal; a plain build runs it only when the order file is missing or stale
      --no-pgo-train never run it
      --layout-order-out <path>
                     where --pgo writes the order file
      --dynamic      embed the dynamic engine (adds ~620KB; static stays the default)
      --ffi <file>   bind signature-only TypeScript declarations to native
                     C symbols and link the manifest's archives/libraries
      --npm-static <pkg[,pkg…]|auto>
                     compile the named npm packages' shipped JS statically as
                     program modules (repeatable; "auto" opts in every eligible
                     direct import: own .d.ts, unminified JS, no build-transform
                     markers). A package preflight refuses falls back to the
                     island (--dynamic) with a coverage-report note — opt-in,
                     experimental
      --provenance-sources
                     EXPERIMENTAL: compile npm dependencies from their
                     provenance-attested SOURCE (fetched at the attested
                     commit) as static program modules. A package whose
                     attestation is unusable keeps the island path (a note).
                     A package npm publishes NO attestation for (HTTP 404)
                     compiles from its registry TARBALL, verified against the
                     integrity digest in the project's pnpm-lock.yaml or
                     package-lock.json; its provenance line reads
                     npm-tarball://<name>@<version>. If that digest is
                     missing, the bytes cannot be obtained, or they do not
                     hash to it, the build is REFUSED naming the package
  -h, --help         show this help
  -v, --version      print the version
`;

/** The version of the installed package. Read from the manifest rather than
 * baked in by the build, so a stamped release and a source checkout answer
 * the same way. */
function version(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // dist/main.js at install time, src/main.ts under tsx: the manifest is
  // one level up from either.
  const manifest = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")) as { version?: string };
  return manifest.version ?? "unknown";
}

/* The exit discipline: NEVER process.exit() after writing output. stdout/
 * stderr to a PIPE are async streams — process.exit() drops whatever libuv
 * hasn't flushed yet, which truncates large diagnostic renders at the pipe
 * buffer (observed: 64KB cut mid-code-frame). Every path sets
 * process.exitCode and returns instead; Node exits naturally once the
 * streams drain. */
class CliExit extends Error {
  constructor(readonly code: number) {
    super(`exit ${code}`);
  }
}

function fail(msg: string): never {
  process.stderr.write(msg + "\n");
  throw new CliExit(1);
}

/** parseArgs, with its throw turned into the CLI's own one-line error.
 * Unparseable arguments are a USER error — an unknown flag or a missing
 * value used to reach the top level as an uncaught ERR_PARSE_ARGS_* and
 * print a Node stack trace over the user's terminal. */
function parseCli(): ReturnType<typeof parseArgs<{ options: typeof CLI_OPTIONS; allowPositionals: true; allowNegative: true }>> {
  try {
    return parseArgs({ options: CLI_OPTIONS, allowPositionals: true, allowNegative: true });
  } catch (err) {
    // parseArgs appends a paragraph about `--` and positionals to the
    // unknown-option message; the first sentence is the part that names
    // what was wrong, and USAGE below already covers what was meant.
    const raw = err instanceof Error ? err.message : String(err);
    const msg = raw.split("\n")[0]!.split(". ")[0]!;
    fail(`scriptc: ${msg}\n\n${USAGE}`);
  }
}

const CLI_OPTIONS = {
  out: { type: "string", short: "o" },
  // No parseArgs default: unset means the compiler's default lane
  // (LLVM with the transparent C fallback); an explicit value pins.
  backend: { type: "string" },
  "from-c": { type: "boolean", default: false },
  "from-kept": { type: "boolean", default: false },
  "keep-c": { type: "boolean", default: true },
  "emit-ir": { type: "boolean", default: false },
  sanitize: { type: "boolean", default: false },
  "layout-profile": { type: "boolean", default: false },
  "layout-order": { type: "string" },
  // declared only so parseArgs accepts the spelling: with allowNegative it arrives as `layout-order: false` (read below), never as this key
  "no-layout-order": { type: "boolean", default: false },
  pgo: { type: "boolean", default: false },
  "pgo-run": { type: "string" },
  "pgo-signal": { type: "string" },
  "pgo-no-signal": { type: "boolean", default: false },
  "pgo-timeout": { type: "string" },
  "layout-order-out": { type: "string" },
  // no default: absent = ask the terminal, --pgo-train runs a project's training command without one, --no-pgo-train never runs it
  "pgo-train": { type: "boolean" },
  // declared only so parseArgs accepts the spelling, as no-layout-order: it arrives as `pgo-train: false`
  "no-pgo-train": { type: "boolean", default: false },
  save: { type: "boolean", default: false },
  dynamic: { type: "boolean", default: false },
  ffi: { type: "string" },
  "npm-static": { type: "string", multiple: true },
  "provenance-sources": { type: "boolean", default: false },
  lib: { type: "boolean", default: false },
  profile: { type: "string" },
  help: { type: "boolean", short: "h", default: false },
  version: { type: "boolean", short: "v", default: false },
} as const;

async function main(): Promise<number> {
  const { values, positionals } = parseCli();

  if (values.version) {
    process.stdout.write(`${version()}\n`);
    return 0;
  }

  if (values.help || positionals.length === 0) {
    process.stdout.write(USAGE);
    return values.help ? 0 : 1;
  }

  const [command, inputArg] = positionals;
  if (command === "layout-order") {
    const profileArg = positionals[2];
    if (inputArg === undefined || profileArg === undefined) fail(`usage: scriptc layout-order <exe> <profile> [-o order.txt]\n\n${USAGE}`);
    const text = layoutOrderFromProfile(resolve(inputArg), readFileSync(resolve(profileArg), "utf8"));
    if (values.out) writeFileSync(resolve(values.out), text);
    else process.stdout.write(text);
    return 0;
  }
  if (command !== "build" && command !== "run" && command !== "coverage") {
    fail(`unknown command "${command}"\n\n${USAGE}`);
  }
  if (values.lib) {
    // LIBRARY mode: the profile names the entry module and pins the
    // emission; the executable lane's mode flags have no meaning here
    // (library artifacts are static-tier only, and there is no fallback
    // concept — bare npm specifiers are static-or-refuse: the npm-static
    // eligibility bar runs automatically, eligible packages compile into
    // the graph, ineligible ones refuse with SC4013).
    if (command !== "build") fail(`--lib is a build mode (scriptc build --lib --profile <p.json>)\n\n${USAGE}`);
    const profileArg = values.profile;
    if (!profileArg) fail(`scriptc build --lib needs --profile <profile.json>\n\n${USAGE}`);
    if (inputArg) {
      fail("scriptc build --lib takes no input positional: the profile names the entry module");
    }
    if (values.dynamic || values.backend !== undefined || values.ffi !== undefined || (values["npm-static"] ?? []).length > 0) {
      fail(
        "scriptc build --lib takes no --dynamic/--backend/--npm-static/--ffi: the profile pins the emission, npm imports are judged automatically, and outbound FFI currently belongs to executable builds",
      );
    }
    const profilePath = resolve(profileArg);
    const libOutDir = values.out ? dirname(resolve(values.out)) : join(dirname(profilePath), ".scriptc");
    const result = await compileLibrary({
      profilePath,
      outDir: libOutDir,
      ...(values.out ? { outPath: resolve(values.out) } : {}),
      emitIr: values["emit-ir"],
      sanitize: values.sanitize,
    });
    if (!result.ok) {
      const color = process.stderr.isTTY ?? false;
      process.stderr.write(renderAll(result.diagnostics, result.sourceTexts, { color }) + "\n");
      const n = result.diagnostics.length;
      process.stderr.write(`\n${n} error${n === 1 ? "" : "s"}.\n`);
      return 1;
    }
    if (!values["keep-c"]) rmSync(result.cPath, { force: true });
    process.stdout.write(`${result.archivePath}\n`);
    // The contract sidecar rides the same invocation when the profile
    // declares one — name it so the embedder's tooling knows where to look.
    if (result.sidecarPath !== undefined) process.stdout.write(`${result.sidecarPath}\n`);
    return 0;
  }
  if (!inputArg) fail(`missing input file\n\n${USAGE}`);
  const input = resolve(inputArg);
  const ffiProfilePath = values.ffi !== undefined ? resolve(values.ffi) : undefined;
  const backend = values.backend;
  if (backend !== undefined && backend !== "c" && backend !== "llvm") {
    fail(`unknown backend "${backend}" (supported: c, llvm)\n\n${USAGE}`);
  }

  // --npm-static: repeatable and comma-splittable; the literal "auto"
  // switches to eligibility-based detection (mixing "auto" with names
  // is rejected — the shapes answer different questions).
  const npmStaticRaw = (values["npm-static"] ?? []).flatMap((v) => v.split(",")).map((v) => v.trim()).filter((v) => v !== "");
  let npmStatic: string[] | "auto" | undefined;
  if (npmStaticRaw.includes("auto")) {
    if (npmStaticRaw.length > 1) fail(`--npm-static auto cannot be combined with package names\n\n${USAGE}`);
    npmStatic = "auto";
  } else if (npmStaticRaw.length > 0) {
    npmStatic = npmStaticRaw;
  }

  // --provenance-sources resolves BEFORE the program loads (tsgo needs the
  // source "paths" at creation): attestations and source trees fetch (or
  // ride the content-addressed cache / the offline manifest), the registry
  // installs, and every fallback prints as a note — never a failure.
  let provenance: Awaited<ReturnType<typeof resolveProvenanceSources>> | null = null;
  if (values["provenance-sources"]) {
    try {
      provenance = await resolveProvenanceSources(input);
    } catch (e) {
      // A package with no attestation whose tarball could not be verified
      // against the lockfile: refused at build time, never an island.
      if (e instanceof ProvenanceRefusalError) fail(e.message);
      throw e;
    }
  }
  // ALWAYS, including with null. The registry's own state starts null so a
  // fresh process cannot tell the difference, but the setter also hands the
  // diagnostics layer this run's fetch failures -- and leaving that unset
  // means a build in a process where an EARLIER build used provenance
  // inherits the earlier run's failures and prints hints about a package
  // this build never resolved. One build per process in the CLI; the test
  // harness runs many in one worker, which is where an order-dependent
  // diagnostic would surface as a flake rather than as a bug.
  setProvenanceSources(provenance);
  if (provenance !== null) {
    for (const pkg of provenance.packages) {
      process.stderr.write(
        `provenance: ${pkg.name}@${pkg.version} ← ${pkg.repo.replace(/^git\+/, "")} @ ${pkg.commit.slice(0, 12)} (source compiles statically)\n`,
      );
    }
    for (const note of provenance.notes) process.stderr.write(`provenance: ${note}\n`);
  }

  if (command === "coverage") {
    const { coverage, sourceTexts } = analyze(input, {
      dynamic: values.dynamic,
      ...(npmStatic !== undefined ? { npmStatic } : {}),
      ...(ffiProfilePath !== undefined ? { ffiProfilePath } : {}),
    });
    const color = process.stdout.isTTY ?? false;
    // Streamed. A report over a large dependency graph joins into a string
    // past V8's maximum length, and the command then dies with RangeError
    // after doing every bit of the work.
    //
    // Bounded by CHARACTERS, not by line count: the long lines here are
    // type spellings, and a fixed number of them is no bound at all — a
    // 2048-line chunk of those overflowed just the same.
    const covLines = renderCoverageLines(coverage, { color, sourceTexts });
    const COV_CHUNK_CHARS = 1 << 20;
    let pending = "";
    for (const line of covLines) {
      if (pending.length + line.length + 1 > COV_CHUNK_CHARS && pending.length > 0) {
        process.stdout.write(pending);
        pending = "";
      }
      // A single line past the bound goes out on its own rather than
      // growing the buffer to hold it.
      if (line.length + 1 > COV_CHUNK_CHARS) {
        process.stdout.write(line + "\n");
        continue;
      }
      pending += line + "\n";
    }
    if (pending.length > 0) process.stdout.write(pending);
    return coverage.preflightFailed ? 1 : 0;
  }

  const outDir = values.out ? dirname(resolve(values.out)) : join(dirname(input), ".scriptc");
  const stem = basename(input).replace(/\.keep\.json$/, "").replace(/\.(ts|js|mjs|cjs|c|ll)$/, "");
  const outPath = values.out ? resolve(values.out) : join(outDir, defaultExecutableName(stem));

  // The order file a normal build applies: --layout-order names one; otherwise `<entry>.scriptc-order.txt` beside the entry, unless
  // --no-layout-order. One stderr line says it was applied.
  const entryOrderPath = join(dirname(input), `${basename(input).replace(/\.(ts|js|mjs|cjs)$/, "")}.scriptc-order.txt`);
  const resolveLayoutOrder = (): string | undefined => {
    // parseArgs runs with allowNegative, so `--no-layout-order` arrives as `layout-order: false`
    if ((values["layout-order"] as unknown) === false || values["no-layout-order"]) return undefined;
    if (typeof values["layout-order"] === "string") return resolve(values["layout-order"]);
    if (values["layout-profile"] || values["from-kept"] || values["from-c"]) return undefined;
    if (!existsSync(entryOrderPath)) return undefined;
    process.stderr.write(`scriptc: layout order applied: ${entryOrderPath}\n`);
    return entryOrderPath;
  };

  interface BuildOverrides {
    outPath?: string;
    unitStore?: UnitStore;
    /** Leave the emitted program on disk and say where it is: the caller links it again and removes it. */
    retain?: (emitted: { cPath: string; files: string[] }) => void;
    layoutProfile?: boolean;
    /** `null`: no order file at all (not even the beside-the-entry one). */
    layoutOrder?: string | null;
  }
  let lastSources: string[] = [];
  const build = async (ov: BuildOverrides = {}): Promise<string> => {
    const buildOut = ov.outPath ?? outPath;
    if (values["from-kept"]) {
      if (ffiProfilePath !== undefined) fail("--ffi cannot be combined with --from-kept (a keep file does not record the libraries)");
      if (typeof values["layout-order"] === "string") {
        fail("--layout-order changes the emitted program, so it needs a real build; --from-kept only re-runs clang and the link");
      }
      if (backend !== undefined || npmStatic !== undefined) fail("--backend and --npm-static pick what is emitted: --from-kept uses the kept build as it is");
      try {
        await compileKept(input, {
          outPath: buildOut,
          sanitize: values.sanitize,
          dynamic: values.dynamic,
          ...(values["layout-profile"] ? { layoutProfile: true } : {}),
        });
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
      return buildOut;
    }
    if (values["from-c"]) {
      if (ffiProfilePath !== undefined) {
        fail("--ffi is a TypeScript/JavaScript compiler feature and cannot be combined with --from-c");
      }
      await compileC({ cPath: input, outPath: buildOut, sanitize: values.sanitize, dynamic: values.dynamic });
      return buildOut;
    }
    const layoutOrderPath = ov.layoutOrder === undefined ? resolveLayoutOrder() : ov.layoutOrder === null ? undefined : ov.layoutOrder;
    const result = await compile(input, {
      outPath: buildOut,
      outDir,
      emitIr: values["emit-ir"],
      sanitize: values.sanitize,
      dynamic: values.dynamic,
      ...(values["layout-profile"] || ov.layoutProfile ? { layoutProfile: true } : {}),
      ...(layoutOrderPath !== undefined ? { layoutOrder: layoutOrderPath } : {}),
      ...(ov.unitStore !== undefined ? { unitStore: ov.unitStore } : {}),
      ...(backend !== undefined ? { backend } : {}),
      ...(npmStatic !== undefined ? { npmStatic } : {}),
      ...(ffiProfilePath !== undefined ? { ffiProfilePath } : {}),
    });
    if (!result.ok) {
      const color = process.stderr.isTTY ?? false;
      process.stderr.write(renderAll(result.diagnostics, result.sourceTexts, { color }) + "\n");
      const n = result.diagnostics.length;
      process.stderr.write(`\n${n} error${n === 1 ? "" : "s"}.\n`);
      throw new CliExit(1);
    }
    lastSources = result.sources ?? lastSources;
    // The lane-change note: the ONLY case where silence would be dishonest
    // is the default lane quietly building through C — one stderr line
    // names the refusal. A successful LLVM build is the documented default
    // (and the kept .ll next to the binary is the durable record), and an
    // explicit --backend was the user's own choice — neither gets a line.
    if (result.llvmRefusal !== undefined) {
      process.stderr.write(`scriptc: backend c (llvm refused: ${result.llvmRefusal})\n`);
    }
    // --npm-static outcomes. Silence here IS dishonest: the opt-in changes
    // what is in the binary, and without a line the only mention of the
    // package stays the provenance note ("no provenance attestation
    // published; island path used") -- which reads as though the island were
    // used even when the package was compiled in. Measured on argo-codec:
    // the opt-in could be confirmed only by scanning the emitted C for the
    // package's symbols. Both outcomes print, because a silent FALLBACK is
    // the more expensive of the two to discover late.
    for (const st of result.npmStatic ?? []) {
      process.stderr.write(
        st.status === "static"
          ? `npm-static: ${st.package} compiled statically into the program\n`
          : `npm-static: ${st.package} FELL BACK to the island — ${st.detail ?? "no reason recorded"}\n`,
      );
    }
    // SC6xxx ADVICE: the build succeeded and these say something true
    // about what it compiled to that the source does not show. On stderr,
    // after the binary is real, and NEVER counted as an error — the exit
    // code and the printed path are exactly what they were without them.
    if (result.advisories !== undefined && result.advisories.length > 0) {
      const color = process.stderr.isTTY ?? false;
      process.stderr.write(
        renderAll(result.advisories, result.sourceTexts ?? new Map(), { color }) + "\n",
      );
      const n = result.advisories.length;
      process.stderr.write(`\n${n} advisor${n === 1 ? "y" : "ies"} (the build succeeded).\n`);
    }
    if (ov.retain !== undefined) {
      ov.retain({ cPath: result.cPath, files: [result.cPath, ...(result.cPathParts ?? []), ...(result.cPathHeader !== undefined ? [result.cPathHeader] : [])] });
    } else if (!values["keep-c"]) {
      rmSync(result.cPath, { force: true });
      // A split program's other units and their shared header go with it:
      // "delete the generated program TU" means the whole emission, not
      // the first file of it.
      for (const p of result.cPathParts ?? []) rmSync(p, { force: true });
      if (result.cPathHeader !== undefined) rmSync(result.cPathHeader, { force: true });
    }
    return result.binaryPath;
  };

  /** A training run of a project's own command that did not give an order: the build goes on as the plain one. */
  class TrainingFailed extends Error {}
  /** `--pgo-run`, given on the command line or (`config`) stated by the project. A project's command never fails the build: `keep` says
   * the output already holds a binary (an order file that went stale), otherwise the plain binary of this run becomes the output. */
  const pgoBuild = async (config?: PgoConfig, keep = false): Promise<number> => {
    const bail: (message: string) => never = config === undefined ? fail : (message) => { throw new TrainingFailed(message); };
    if (command !== "build") fail(`--pgo-run is a build mode (scriptc build <entry> --pgo-run "<cmd>" ...)\n\n${USAGE}`);
    if (values["from-kept"] || values["from-c"] || values["layout-profile"] || values["layout-order"] !== undefined) {
      fail(`--pgo drives its own instrumented and ordered builds: it cannot be combined with --from-kept, --from-c, --layout-profile or --layout-order\n\n${USAGE}`);
    }
    if (process.platform === "win32") fail("--pgo needs SIGUSR1 and is not supported on Windows");
    const runCmd = config === undefined ? values["pgo-run"] : config.run;
    if (runCmd === undefined || runCmd.trim() === "") {
      fail(`--pgo needs --pgo-run "<cmd>": the profiling run executes your program and is never inferred\n\n${USAGE}`);
    }
    const sig = config === undefined ? values["pgo-signal"] : config.signal;
    if (sig !== undefined && values["pgo-no-signal"]) {
      fail(`--pgo takes at most one of --pgo-signal <regex> and --pgo-no-signal\n\n${USAGE}`);
    }
    let signalRe: RegExp | null = null;
    if (sig !== undefined) {
      try {
        signalRe = new RegExp(sig);
      } catch (e) {
        fail(`--pgo-signal: not a regular expression: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const timeoutS = config !== undefined ? config.timeout ?? 120 : values["pgo-timeout"] === undefined ? 120 : Number(values["pgo-timeout"]);
    if (!Number.isFinite(timeoutS) || timeoutS <= 0) fail("--pgo-timeout needs a positive number of seconds");
    let argv: string[];
    try {
      argv = splitArgv(runCmd);
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
    const orderOut = values["layout-order-out"] !== undefined ? resolve(values["layout-order-out"]) : entryOrderPath;
    const work = mkdtempSync(join(tmpdir(), "scriptc-pgo-"));
    const profBin = `${outPath}.pgo-prof`;
    const profilePath = join(work, "profile.txt");
    const runOptions = { argv, cwd: config?.dir ?? dirname(input), group: config !== undefined, profilePath, pidPath: join(work, "pid"), signal: signalRe, timeoutMs: timeoutS * 1000 };
    /** What both paths do with a finished run: judge it, write the order file, link the ordered binary. */
    const finish = async (run: ProfilingResult, steps: number, unitStore?: UnitStore, emitted?: { cPath: string; files: string[] }): Promise<number> => {
      if (signalRe !== null && !run.signalled) {
        bail(`--pgo-signal ${JSON.stringify(sig)} never matched a line of the command's output (or the profiled program never started), so no epoch signal was sent. ` +
          `Fix the pattern, or use --pgo-no-signal for a single-epoch profile.`);
      }
      if (!run.timedOut && run.exitCode !== 0) bail(`--pgo-run exited with status ${run.exitCode}; the profile of a failed run is not trusted`);
      // a training that had to be stopped has not done what it was for (a service it needs is down, most often)
      if (run.timedOut && config !== undefined) bail(`the command did not end within ${timeoutS}s`);
      if (run.timedOut) process.stderr.write(`pgo: the run reached --pgo-timeout (${timeoutS}s) and was stopped; its profile is used\n`);
      process.stderr.write(`pgo: ${steps - 1}/${steps} order file ${orderOut}\n`);
      const profile = readFileSync(profilePath, "utf8");
      const text = layoutOrderFromProfile(profBin, profile);
      const refusal = poorOrderRefusal(profile, text, orderOut);
      if (refusal !== null) bail(refusal);
      writeFileSync(orderOut, existsSync(orderOut) ? mergeLayoutOrder(text, readFileSync(orderOut, "utf8"), definedFunctionNames(profBin)) : text);
      process.stderr.write(`pgo: ${steps}/${steps} ordered ${unitStore === undefined ? "build" : "link"}\n`);
      const compiledBefore = unitStore?.compiled ?? 0;
      // Where the linker orders, the first build's own emitted files are linked again: no second frontend, and the same text to the byte.
      let finalBinary = outPath;
      let relink = unitStore !== undefined && emitted !== undefined && ffiProfilePath === undefined && (await layoutLinkOrderingAvailable());
      if (relink && hashEmitted(emitted!) !== emittedHash) {
        process.stderr.write(`pgo: the first build's emitted files changed during the profiling run; building again\n`);
        relink = false;
      }
      if (relink) {
        await compileKept(keepFilePath(emitted!.cPath), { outPath, sanitize: values.sanitize, dynamic: values.dynamic, layoutOrder: orderOut, unitStore: unitStore! });
      } else {
        finalBinary = await build({ layoutOrder: orderOut, ...(unitStore === undefined ? {} : { unitStore }) });
      }
      if (unitStore !== undefined) {
        const again = unitStore.compiled - compiledBefore;
        process.stderr.write(`pgo: ${unitStore.reused} program unit(s) linked from the first build, ${again} compiled again` +
          (again === 0 ? "" : " (no linker here can order, so the order is applied to the program text)") + `\n`);
      }
      if (config !== undefined) rememberTraining(input, config, true, lastSources);
      process.stderr.write(`scriptc: layout order applied: ${orderOut}\n`);
      process.stdout.write(`${finalBinary}\n`);
      return 0;
    };
    const profileRun = (bin: string, extraEnv: Record<string, string> = {}): Promise<ProfilingResult> =>
      runProfiling({ ...runOptions, bin, env: extraEnv });
    let emitted: { cPath: string; files: string[] } | undefined;
    let emittedHash = "";
    // What the relink would read: the emitted files and their keep record, as the first build left them.
    const hashEmitted = (e: { cPath: string; files: string[] }): string => {
      const h = createHash("sha256");
      for (const f of [...e.files, keepFilePath(e.cPath)]) h.update(f).update("\0").update(existsSync(f) ? readFileSync(f) : "missing").update("\0");
      return h.digest("hex");
    };
    const cleanUp = (): void => {
      rmSync(profBin, { force: true });
      rmSync(work, { recursive: true, force: true });
      if (!values["keep-c"]) for (const f of emitted?.files ?? []) rmSync(f, { force: true });
    };
    // Ctrl-C and kill end the process without reaching `finally`: the work directory (the kept objects) must not stay on the user's disk.
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const onSignal = (name: NodeJS.Signals): void => {
      cleanUp();
      process.exit(name === "SIGINT" ? 130 : name === "SIGTERM" ? 143 : 129);
    };
    for (const name of signals) process.once(name, onSignal);
    // the profiled binary of the recorder path is the plain build; the instrumented one is not
    let plainBuilt = false;
    let started = false;
    try {
      // The recorder path: build once, watch the plain program from outside, link again in the recorded order.
      const recorder = await buildRecorder(work);
      let why = "refusal" in recorder ? recorder.refusal : null;
      if ("path" in recorder) {
        const unitStore: UnitStore = { dir: join(work, "units"), compiled: 0, reused: 0 };
        process.stderr.write(`pgo: 1/3 build\n`);
        await build({ outPath: profBin, layoutOrder: null, unitStore, retain: (e) => { emitted = e; } });
        plainBuilt = started = true;
        emittedHash = emitted === undefined ? "" : hashEmitted(emitted);
        process.stderr.write(`pgo: 2/3 profiling run, recorded from outside: ${runCmd}\n`);
        // The command gets the recorder as {bin}; it starts the program itself.
        const planted = process.env["SCRIPTC_PGO_PLANT"];
        const plant = planted === "midway" || planted === "eintr" ? { SCR_RECORD_PLANT: planted } : {};
        const run = await profileRun(recorder.path, { SCR_RECORD_TARGET: profBin, ...plant }).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))));
        const status = existsSync(`${profilePath}.status`) ? readFileSync(`${profilePath}.status`, "utf8").trim() : null;
        if (!(run instanceof Error) && status === "attached") return await finish(run, 3, unitStore, emitted);
        // no second run of a command that did not end
        if (config !== undefined && run instanceof Error && (run as { timedOut?: boolean }).timedOut === true) bail(`the command did not end within ${timeoutS}s`);
        // No status: the command never started the program, which is the command's error on either path.
        if (status === null) bail(run instanceof Error ? run.message : `--pgo-run: the command did not start {bin} (or $SCR_PGO_BIN)`);
        why = status === "attached" ? "it did not finish its record" : status.replace(/^failed: /, "");
        rmSync(profilePath, { force: true });
      }
      process.stderr.write(`pgo: the recorder cannot be used here (${why}); instrumented build instead\n`);
      process.stderr.write(`pgo: 1/4 instrumented build\n`);
      plainBuilt = false;
      await build({ outPath: profBin, layoutProfile: true, layoutOrder: null });
      started = true;
      process.stderr.write(`pgo: 2/4 profiling run: ${runCmd}\n`);
      const run = await profileRun(profBin).catch((e: unknown) => bail(e instanceof Error ? e.message : String(e)));
      return await finish(run, 4);
    } catch (e) {
      // a program that does not compile failed before anything ran, and fails here as it always does
      if (config === undefined || !started || (e instanceof CliExit && !plainBuilt)) throw e;
      process.stderr.write(`scriptc: the training run gave no order (${e instanceof Error ? e.message : String(e)}); this is the build without it\n`);
      rememberTraining(input, config, false, lastSources);
      if (!keep) {
        if (plainBuilt) renameSync(profBin, outPath);
        else await build({ layoutOrder: null });
      }
      process.stdout.write(`${outPath}\n`);
      return 0;
    } finally {
      for (const name of signals) process.removeListener(name, onSignal);
      cleanUp();
    }
  };

  if (values.save && values["pgo-run"] === undefined) fail(`--save goes with --pgo-run "<cmd>"\n\n${USAGE}`);
  if (values.pgo || values["pgo-run"] !== undefined) {
    const code = await pgoBuild();
    if (code === 0 && values.save) {
      const run = values["pgo-run"]!;
      const signal = values["pgo-signal"];
      const timeout = values["pgo-timeout"] === undefined ? undefined : Number(values["pgo-timeout"]);
      const refusal = savePgoConfig(input, run, signal, timeout);
      if (refusal !== null) fail(refusal);
      rememberAnswer(input, { run, ...(signal === undefined ? {} : { signal }), ...(timeout === undefined ? {} : { timeout }) }, true);
      process.stderr.write(`scriptc: the command is in package.json ("scriptc.pgoRun"): a plain build records the order again when it has to\n`);
    }
    return code;
  }

  // The project's own training command: a build that would pick the order file up by itself records it when it is missing or stale.
  const stated = command === "build" && !values["layout-profile"] && !values["from-c"] && !values["from-kept"] && !values.lib &&
    values["layout-order"] === undefined && !values["no-layout-order"] && process.platform === "linux" && buildTargetPlatform() === "linux"
    ? readPgoConfig(input)
    : null;
  const terminal = values["pgo-train"] === true || process.env["SCRIPTC_PGO_TTY"] === "1" || (process.stderr.isTTY === true && !process.env["CI"]);
  let train: PgoConfig | undefined;
  if (stated !== null && "refusal" in stated) process.stderr.write(`scriptc: ${stated.refusal}; no training run\n`);
  else if (stated !== null && values["pgo-train"] !== false && !values["no-pgo-train"]) train = stated;
  const force = values["pgo-train"] === true;
  /** Whether the project's command may run now: said yes to on this machine, for this very text, or for this build. */
  const mayRun = async (config: PgoConfig, why: string): Promise<boolean> => {
    let yes = force;
    if (!yes && !terminal) {
      process.stderr.write(`scriptc: ${why}; the training command of ${config.file} is not run without a terminal (--pgo-train runs it, or check the order file in)\n`);
      return false;
    }
    if (!yes) {
      const answered = answerFor(input, config);
      if (answered === false) {
        process.stderr.write(`scriptc: ${why}; the training command of ${config.file} was declined on this machine (--pgo-train runs it)\n`);
        return false;
      }
      yes = answered === true;
    }
    if (!yes) {
      if (process.stdin.isTTY !== true && process.env["SCRIPTC_PGO_TTY"] !== "1") {
        process.stderr.write(`scriptc: ${why}; the training command of ${config.file} has not been allowed on this machine and cannot be asked about here (--pgo-train runs it)\n`);
        return false;
      }
      yes = await askToRun(config);
      rememberAnswer(input, config, yes);
      if (!yes) return false;
    }
    process.stderr.write(`scriptc: ${why}; running the training command of ${config.file} (--no-pgo-train turns it off): ${config.run}\n`);
    return true;
  };
  if (train !== undefined && !existsSync(entryOrderPath)) {
    const before = force ? null : sameTraining(input, train);
    if (before !== null && !before.ok) {
      process.stderr.write(`scriptc: the training run gave no order for this command and these sources; not run again until one of them changes (--pgo-train runs it now)\n`);
    } else if (await mayRun(train, "no order file yet")) {
      return await pgoBuild(train);
    }
  }

  const binary = await build();
  if (train !== undefined && existsSync(entryOrderPath) && layoutOrderWentStale()) {
    if (!force && sameTraining(input, train) !== null) {
      process.stderr.write(`scriptc: the order file is stale and this command already ran on these sources; not run again until one of them changes (--pgo-train runs it now)\n`);
    } else if (await mayRun(train, "the order file is stale")) {
      return await pgoBuild(train, true);
    }
  }

  // A Linux build with no order file says how to record one. Nothing of the program runs for it.
  if (train === undefined && command === "build" && !values["layout-profile"] && !values["from-c"] && !values["from-kept"] &&
    values["layout-order"] === undefined && !values["no-layout-order"] && !existsSync(entryOrderPath) && buildTargetPlatform() === "linux") {
    process.stderr.write(`scriptc: no layout order file; \`scriptc build ${inputArg} --pgo-run "<command that exercises the program>"\` records one and lowers peak memory\n`);
    if (stated === null && terminal && firstHintFor(input)) {
      process.stderr.write(`scriptc: put that command in package.json as "scriptc": { "pgoRun": "<command>" } and the ordered build is your normal build\n`);
    }
  }

  if (command === "run") {
    return new Promise<number>((resolveExit) => {
      const child = spawn(binary, [], { stdio: "inherit" });
      child.on("exit", (code, signal) => {
        if (signal) {
          process.stderr.write(`scriptc: program killed by ${signal}\n`);
          resolveExit(1);
        } else {
          resolveExit(code ?? 0);
        }
      });
    });
  }
  process.stdout.write(`${binary}\n`);
  return 0;
}

/** Why the order a profiling run gave must not be written, or null: a run that recorded nothing, or a server nobody connected to (it
 * records startup only). A run that merely covers less than an earlier one is merged with it, not judged. */
function poorOrderRefusal(profile: string, text: string, orderOut: string): string | null {
  const kept = existsSync(orderOut) ? `${orderOut} was left as it was` : "no order file was written";
  if (parseLayoutOrder(text).rank.size === 0) return `--pgo-run: the run recorded no function; ${kept}`;
  const traffic = layoutProfileTraffic(profile);
  if (traffic.listens > 0 && traffic.accepts === 0) {
    return `--pgo-run: the program listened for connections and none arrived, so the run saw no traffic and recorded startup only; ${kept}. ` +
      `Make the --pgo-run command send the program the requests it serves.`;
  }
  return null;
}

try {
  process.exitCode = await main();
} catch (err) {
  if (err instanceof CliExit) process.exitCode = err.code;
  else throw err;
}
