/* The SCRIPTC_CC / SCRIPTC_TARGET driver contract (cc.ts):
 *
 * - The DEFAULT path is pinned: no SCRIPTC_CC (or SCRIPTC_CC=clang) resolves to
 *   ["clang"]. macOS keeps zero extra args; host Linux adds glibc's
 *   -D_GNU_SOURCE compile flag and trailing -lm link library.
 *   SCRIPTC_TARGET without zigcc is an error, not a silently different clang
 *   invocation.
 * - SCRIPTC_CC=zigcc drives `zig cc`. Host-native zigcc builds must produce a
 *   working binary (zig cc is clang underneath); SCRIPTC_TARGET cross builds
 *   must produce an ELF for linux triples and reject the features whose
 *   inputs are host-built (vendored archives, system libs, kqueue units).
 *
 * The native-clang leg runs everywhere (and is selected alone by the
 * ubuntu/glibc CI job). The zig-requiring legs skip when zig is not on
 * PATH — the driver pins above run everywhere.
 */
import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { assertRuntimeUnitsClosed, compileC, resolveCc, runtimeSrcDir, runtimeUnitDeps, vendorArchiveToolchain } from "../src/backend/cc.js";

const execFileAsync = promisify(execFile);

function onPath(cmd: string, arg: string): boolean {
  try {
    execFileSync(cmd, [arg], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const ZIG = onPath("zig", "version");
/* The default driver is `clang`, and until now the leg that SPAWNS it ran
 * unconditionally: on a box with only zig installed it failed as `spawn
 * clang ENOENT`, which reads as "the driver is broken" and means "the
 * harness could not run". packages/runtime/test/cc.ts made exactly this
 * argument for the runtime's C tests; the compiler's driver test kept the
 * hardcoded spawn. Skipping it needs a counterweight, or a box with
 * NEITHER compiler would report a green driver suite that built nothing —
 * "host-native build coverage" below is that counterweight. */
const CLANG = onPath("clang", "--version");

/* C's `printf("\n")` on a Windows stdio stream is CRLF by design (text-mode
 * translation in the CRT, not anything the driver chose), so a build test's
 * stdout expectation has to be spelled in line ENDINGS, not bytes. */
const lines = (s: string): string => s.split("\r\n").join("\n");

test("default driver keeps bare clang while selecting host platform flags", () => {
  for (const env of [{}, { SCRIPTC_CC: "clang" }, { SCRIPTC_CC: "" }]) {
    const d = resolveCc(env, "darwin", "arm64");
    expect(d.argv).toEqual(["clang"]);
    expect(d.target).toBeNull();
    expect(d.targetArgs).toEqual([]);
    expect(d.linkArgs).toEqual([]);

    const linux = resolveCc(env, "linux", "arm64");
    expect(linux.argv).toEqual(["clang"]);
    expect(linux.target).toBeNull();
    expect(linux.targetArgs).toEqual(["-D_GNU_SOURCE"]);

    // x86-64 hosts compile every program and runtime object at the x86-64-v2 baseline (clang spelling).
    expect(resolveCc(env, "linux", "x64").targetArgs).toEqual(["-D_GNU_SOURCE", "-march=x86-64-v2"]);
    expect(resolveCc(env, "darwin", "x64").targetArgs).toEqual(["-march=x86-64-v2"]);
    expect(linux.linkArgs).toEqual(["-lm"]);
  }
});

test("SCRIPTC_TARGET without zigcc is an error, never a silent clang cross build", () => {
  expect(() => resolveCc({ SCRIPTC_TARGET: "aarch64-linux-gnu" })).toThrow(/requires SCRIPTC_CC=zigcc/);
  expect(() => resolveCc({ SCRIPTC_CC: "clang", SCRIPTC_TARGET: "aarch64-linux-gnu" })).toThrow(/requires SCRIPTC_CC=zigcc/);
});

test("unknown SCRIPTC_CC values are rejected", () => {
  expect(() => resolveCc({ SCRIPTC_CC: "gcc" })).toThrow(/unknown SCRIPTC_CC/);
});

test("zigcc resolves to `zig cc`; linux triples add -target and -D_GNU_SOURCE", () => {
  const native = resolveCc({ SCRIPTC_CC: "zigcc" }, "darwin", "arm64");
  expect(native.argv).toEqual(["zig", "cc"]);
  expect(native.targetArgs).toEqual([]);
  expect(native.linkArgs).toEqual([]);

  const nativeLinux = resolveCc({ SCRIPTC_CC: "zigcc" }, "linux", "arm64");
  expect(resolveCc({ SCRIPTC_CC: "zigcc" }, "linux", "x64").targetArgs).toEqual(["-D_GNU_SOURCE", "-march=x86_64_v2"]);
  expect(nativeLinux.targetArgs).toEqual(["-D_GNU_SOURCE"]);
  expect(nativeLinux.linkArgs).toEqual(["-lm"]);

  const cross = resolveCc({ SCRIPTC_CC: "zigcc", SCRIPTC_TARGET: "aarch64-linux-gnu.2.36" });
  expect(cross.argv).toEqual(["zig", "cc"]);
  expect(cross.targetArgs).toEqual(["-target", "aarch64-linux-gnu.2.36", "-D_GNU_SOURCE"]);
  expect(cross.linkArgs).toEqual(["-lm"]);

  // Non-linux triples get the -target but not glibc's visibility macro.
  const mac = resolveCc({ SCRIPTC_CC: "zigcc", SCRIPTC_TARGET: "aarch64-macos" });
  expect(mac.targetArgs).toEqual(["-target", "aarch64-macos"]);
  expect(mac.linkArgs).toEqual([]);

  // Windows triples too: mingw-w64 headers expose everything by default.
  const win = resolveCc({ SCRIPTC_CC: "zigcc", SCRIPTC_TARGET: "x86_64-windows-gnu" });
  expect(win.targetArgs).toEqual(["-target", "x86_64-windows-gnu", "-march=x86_64_v2"]);
  expect(win.linkArgs).toEqual([]);
});

/** Runs body with SCRIPTC_CC/SCRIPTC_TARGET set, restoring the previous values. */
async function withCcEnv(cc: string | undefined, target: string | undefined, body: () => Promise<void>): Promise<void> {
  const prevCc = process.env["SCRIPTC_CC"];
  const prevTarget = process.env["SCRIPTC_TARGET"];
  if (cc === undefined) delete process.env["SCRIPTC_CC"];
  else process.env["SCRIPTC_CC"] = cc;
  if (target === undefined) delete process.env["SCRIPTC_TARGET"];
  else process.env["SCRIPTC_TARGET"] = target;
  try {
    await body();
  } finally {
    if (prevCc === undefined) delete process.env["SCRIPTC_CC"];
    else process.env["SCRIPTC_CC"] = prevCc;
    if (prevTarget === undefined) delete process.env["SCRIPTC_TARGET"];
    else process.env["SCRIPTC_TARGET"] = prevTarget;
  }
}

/* Windows will not exec an extensionless file (libuv's lpApplicationName
 * assumes no default extension) and compileC writes exactly the -o name it
 * is given, so the cases below that SPAWN must ask for the suffix. The
 * cross-target cases stay bare: they read the artifact's magic bytes and
 * never execute it. tests/harness/exe.ts carries the full explanation. */
const EXE = process.platform === "win32" ? ".exe" : "";

const HOST_CLANG_C = '#include <stdio.h>\nint main(void) { printf("clang says hi\\n"); return 0; }\n';

test.skipIf(!CLANG)("host-native clang static build compiles the runtime and runs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scr-host-clang-"));
  const cPath = join(dir, "program.c");
  await writeFile(cPath, HOST_CLANG_C);
  const outPath = join(dir, `program${EXE}`);
  // This exact default path caught both Linux regressions: without
  // -D_GNU_SOURCE the glibc headers hide declarations used by the runtime;
  // with the macro but no trailing -lm, the runtime's fmod/exp2 references
  // fail to link. macOS keeps exercising its unchanged bare-clang path.
  await withCcEnv(undefined, undefined, () => compileC({ cPath, outPath }));
  const { stdout } = await execFileAsync(outPath);
  expect(lines(stdout)).toBe("clang says hi\n");
});

/* The accounting gate for the two skipIf's above: a skip must never add up
 * to "no host-native build was ever checked". Same shape as
 * llvm-differential's "tier accounting" and order-parity's "baseline
 * accounting" — it fails when the covered set stops covering, and it names
 * what is missing rather than leaving a count of green tests to decompose. */
test("host-native build coverage: at least one host toolchain was actually exercised", () => {
  expect(
    { clang: CLANG, zig: ZIG },
    "neither clang nor zig is on PATH, so every leg below that SPAWNS a compiler skipped and " +
      "this file checked resolveCc's argv tables and nothing else. Install one, or set SCRIPTC_CC.",
  ).not.toEqual({ clang: false, zig: false });
});

const HELLO_C = '#include <stdio.h>\nint main(void) { printf("zigcc says hi\\n"); return 0; }\n';

describe.skipIf(!ZIG)("zig cc builds (zig on PATH)", () => {
  test("host-native zigcc build compiles the runtime and runs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scr-zigcc-"));
    const cPath = join(dir, "program.c");
    await writeFile(cPath, HELLO_C);
    const outPath = join(dir, `program${EXE}`);
    await withCcEnv("zigcc", undefined, () => compileC({ cPath, outPath }));
    const { stdout } = await execFileAsync(outPath);
    expect(lines(stdout)).toBe("zigcc says hi\n");
  });

  test("cross build for aarch64-linux-gnu produces an ELF", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scr-zigcc-cross-"));
    const cPath = join(dir, "program.c");
    await writeFile(cPath, HELLO_C);
    const outPath = join(dir, "program");
    await withCcEnv("zigcc", "aarch64-linux-gnu.2.36", () => compileC({ cPath, outPath }));
    const magic = (await readFile(outPath)).subarray(0, 4);
    expect([...magic]).toEqual([0x7f, 0x45, 0x4c, 0x46]); // \x7fELF
  });

  test("linux cross builds accept fetch natively (no libcurl); the curl reference keeps its soname stub", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scr-zigcc-gate-"));
    const cPath = join(dir, "program.c");
    // Reference the fetch unit the way every emitted fetch program does
    // (emitter.ts emits the scr_fetch_install call): an unreferenced unit
    // would let the linker drop the dependency chain and prove nothing.
    await writeFile(cPath, 'void scr_fetch_install(void);\nint main(void) {\n  scr_fetch_install();\n  return 0;\n}\n');
    const outPath = join(dir, "program");
    await withCcEnv("zigcc", "aarch64-linux-gnu.2.36", async () => {
      // The NATIVE fetch rides the socket units (scr_net/scr_http/scr_tls
      // + the vendored zlib objects) — the produced ELF carries NO
      // libcurl dependency at all.
      await compileC({ cPath, outPath, dynamic: true, fetch: true });
      const elf = await readFile(outPath);
      expect([...elf.subarray(0, 4)]).toEqual([0x7f, 0x45, 0x4c, 0x46]); // \x7fELF
      expect(elf.includes("libcurl.so.4")).toBe(false);
      // The retired curl REFERENCE (SCRIPTC_FETCH_CURL=1) still links the
      // generated import stub: the binary records DT_NEEDED libcurl.so.4
      // — the string sits verbatim in the ELF's dynamic string table —
      // and binds the target system's real libcurl at load time.
      process.env["SCRIPTC_FETCH_CURL"] = "1";
      try {
        await compileC({ cPath, outPath, dynamic: true, fetch: true });
        const curlElf = await readFile(outPath);
        expect([...curlElf.subarray(0, 4)]).toEqual([0x7f, 0x45, 0x4c, 0x46]);
        expect(curlElf.includes("libcurl.so.4")).toBe(true);
      } finally {
        delete process.env["SCRIPTC_FETCH_CURL"];
      }
    });
  }, 600_000);

  test("cross build for x86_64-windows-gnu produces a PE and accepts events/net/http/dgram/tls/watch/zlib/--dynamic/fetch", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scr-zigcc-win-"));
    const cPath = join(dir, "program.c");
    await writeFile(cPath, HELLO_C);
    const outPath = join(dir, "program.exe");
    await withCcEnv("zigcc", "x86_64-windows-gnu", async () => {
      await compileC({ cPath, outPath });
      const magic = (await readFile(outPath)).subarray(0, 2);
      expect([...magic]).toEqual([0x4d, 0x5a]); // MZ
      // The units with Windows arms link and produce a PE: events (CRT
      // signal + stdin probes), net/http (winsock + the WSAPoll poller
      // backend), dgram/dns (the winsock datagram arm + ws2tcpip's
      // getaddrinfo), tls (mbedTLS compiled for the triple, -lbcrypt for
      // its entropy poll), watch (ReadDirectoryChangesW), zlib
      // (per-target vendored objects).
      await compileC({ cPath, outPath, events: true, net: true, http: true, dgram: true, watch: true, zlib: true, tls: true });
      const magic2 = (await readFile(outPath)).subarray(0, 2);
      expect([...magic2]).toEqual([0x4d, 0x5a]);
      // --dynamic: the engine archive cross-builds for the windows triple
      // (buildEngineArchiveCross), the island's win32 arms (_msize, the
      // winsock hostname) compile, and the link carries the 8MB PE stack
      // reserve for ISL_MAIN_STACK_BUDGET. The Windows differential lane
      // verifies the @dynamic corpus at runtime against the box's Node.
      await compileC({ cPath, outPath, dynamic: true });
      const magic3 = (await readFile(outPath)).subarray(0, 2);
      expect([...magic3]).toEqual([0x4d, 0x5a]);
      // fetch: NATIVE on win32 too (the socket units' win32 arms + the
      // vendored zlib objects — no libcurl contract needed). The retired
      // curl reference's soname-stub arm stays linux-only.
      await compileC({ cPath, outPath, dynamic: true, fetch: true });
      const magic4 = (await readFile(outPath)).subarray(0, 2);
      expect([...magic4]).toEqual([0x4d, 0x5a]);
      process.env["SCRIPTC_FETCH_CURL"] = "1";
      try {
        await expect(compileC({ cPath, outPath, dynamic: true, fetch: true })).rejects.toThrow(/fetch.*not supported for this cross target/s);
      } finally {
        delete process.env["SCRIPTC_FETCH_CURL"];
      }
    });
  }, 600_000);

  test("regex cross-compiles: the vendored libregexp objects build per target", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scr-zigcc-lre-"));
    const cPath = join(dir, "program.c");
    await writeFile(cPath, HELLO_C);
    await withCcEnv("zigcc", "x86_64-windows-gnu", async () => {
      await compileC({ cPath, outPath: join(dir, "win.exe"), regex: true });
      const magic = (await readFile(join(dir, "win.exe"))).subarray(0, 2);
      expect([...magic]).toEqual([0x4d, 0x5a]);
    });
    await withCcEnv("zigcc", "aarch64-linux-gnu.2.36", async () => {
      await compileC({ cPath, outPath: join(dir, "linux"), regex: true });
      const magic = (await readFile(join(dir, "linux"))).subarray(0, 4);
      expect([...magic]).toEqual([0x7f, 0x45, 0x4c, 0x46]);
    });
  });

  test("cross builds accept the event-loop units, regex, zlib, and tls (per-target poller backends, lre and zlib objects, mbedTLS)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scr-zigcc-units-"));
    const cPath = join(dir, "program.c");
    await writeFile(cPath, HELLO_C);
    const outPath = join(dir, "program");
    await withCcEnv("zigcc", "aarch64-linux-gnu.2.36", () =>
      compileC({ cPath, outPath, net: true, http: true, dgram: true, watch: true, events: true, regex: true, zlib: true, tls: true }),
    );
    const magic = (await readFile(outPath)).subarray(0, 4);
    expect([...magic]).toEqual([0x7f, 0x45, 0x4c, 0x46]); // \x7fELF
  });

  test("cross builds accept --dynamic (the engine archive builds per target, no CMake)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "scr-zigcc-dyn-"));
    const cPath = join(dir, "program.c");
    await writeFile(cPath, HELLO_C);
    const outPath = join(dir, "program");
    await withCcEnv("zigcc", "aarch64-linux-gnu.2.36", () => compileC({ cPath, outPath, dynamic: true }));
    const magic = (await readFile(outPath)).subarray(0, 4);
    expect([...magic]).toEqual([0x7f, 0x45, 0x4c, 0x46]); // \x7fELF
  }, 600_000);
});

/* ------------------------- runtime link closure ---------------------------
 * cc.ts hands the linker a HAND-PICKED subset of packages/runtime/src: each
 * optional unit rides a boolean the IR detectors turn on. Nothing forced
 * that subset to be CLOSED, and an unclosed one only ever announced itself
 * as `lld-link: error: undefined symbol: <a C symbol>` at the very end of a
 * build — which is where 2708/2717/2732 died (a KeyObject with no cipher
 * beside it, reaching scr_cipher_new_raw through createCipheriv's KeyObject
 * overload, which used to live in scr_asym.c).
 *
 * The tables are the MEASURED cross-unit reference graph; the check runs on
 * the real argv of every build, so the two cannot drift apart. */
describe("a vendored archive is built by the driver's own compiler", () => {
  // its flags are that compiler's spellings: clang refuses zig's -march=x86_64_v2 as an unknown CPU
  test("native zigcc builds it with zig cc and zig ar, in a cache of its own", () => {
    const tools = vendorArchiveToolchain(resolveCc({ SCRIPTC_CC: "zigcc" }));
    expect(tools.compileArgv).toEqual(["zig", "cc"]);
    expect(tools.arArgv).toEqual(["zig", "ar"]);
    expect(tools.flavor).toBe("-zigcc");
  });

  test("the default path keeps clang, the host ar and its cache name", () => {
    expect(vendorArchiveToolchain(resolveCc({}))).toEqual({ compileArgv: ["clang"], arArgv: ["ar"], flavor: "" });
  });

  test("a cross target keeps zig and names the triple", () => {
    const tools = vendorArchiveToolchain(resolveCc({ SCRIPTC_CC: "zigcc", SCRIPTC_TARGET: "x86_64-linux-gnu" }));
    expect(tools.compileArgv).toEqual(["zig", "cc"]);
    expect(tools.flavor).toBe("-x86_64-linux-gnu");
  });
});

describe("runtime link closure", () => {
  test("both dependency tables name units that actually exist", async () => {
    const present = new Set((await readdir(runtimeSrcDir())).filter((f) => f.endsWith(".c")));
    for (const dynamic of [false, true]) {
      for (const [unit, deps] of Object.entries(runtimeUnitDeps(dynamic))) {
        expect(present, `${unit} (table key)`).toContain(unit);
        for (const dep of deps) expect(present, `${unit} -> ${dep}`).toContain(dep);
      }
    }
  });

  test("an unclosed link set is refused by unit name, not by C symbol", () => {
    const open = (): void => assertRuntimeUnitsClosed(["scr_http2.c", "scr_net.c"], false, "a test");
    expect(open).toThrow(/scr_http2\.c needs scr_http\.c/);
    expect(open).toThrow(/scr_http2\.c needs scr_tls\.c/);
    expect(open).toThrow(/not closed/);
    // The historical failure, in the words the build should have used.
    expect(() => assertRuntimeUnitsClosed(["scr_cipher_key.c", "scr_asym.c"], false, "a test")).toThrow(
      /scr_cipher_key\.c needs scr_cipher_value\.c/,
    );
  });

  test("a closed set passes, and non-runtime inputs are not units", () => {
    expect(() =>
      assertRuntimeUnitsClosed(
        ["scr_asym.c", "scr_cipher.c", "scr_cipher_value.c", "scr_cipher_key.c"],
        false,
        "a test",
      ),
    ).not.toThrow();
    // A program TU that happens to share a name, a vendored source, and a
    // cached object are none of them runtime units.
    expect(() =>
      assertRuntimeUnitsClosed([join(tmpdir(), "scr_http2.c"), "monocypher.c", "scr_net.o"], false, "a test"),
    ).not.toThrow();
  });

  test("the island edges apply to SCR_DYNAMIC builds only", () => {
    // scr_regex.c reaches for the island's JSContext only under the define;
    // a static regex build forced to carry scr_island.c would be a
    // regression, not a fix.
    expect(() => assertRuntimeUnitsClosed(["scr_regex.c", "scr_assert.c"], false, "x")).not.toThrow();
    expect(() => assertRuntimeUnitsClosed(["scr_regex.c", "scr_assert.c"], true, "x")).toThrow(
      /scr_regex\.c needs scr_island\.c/,
    );
  });

  test("compileC's own gates are closed for the units that used to be open", () => {
    // These are the three holes the audit found. Each is asserted through
    // the table rather than through a build so the check is free: what a
    // build would produce for `asym` alone is {scr_asym.c}, for `stream`
    // alone {scr_stream.c, scr_events_emitter.c, scr_dyn_handle.c}, and
    // for `http2` alone the whole server family.
    expect(() => assertRuntimeUnitsClosed(["scr_asym.c"], false, "x")).not.toThrow();
    expect(() =>
      assertRuntimeUnitsClosed(["scr_stream.c", "scr_events_emitter.c", "scr_dyn_handle.c"], false, "x"),
    ).not.toThrow();
    expect(() => assertRuntimeUnitsClosed(["scr_stream.c"], false, "x")).toThrow(
      /scr_stream\.c needs scr_events_emitter\.c/,
    );
  });
});
