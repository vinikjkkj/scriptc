/* --layout-order applied by the LINKER: where the linker has an ordering-file option (GNU ld >= 2.43, lld) the emitted program TU stays in
 * natural order and shares one early-cache entry across every order file, so editing the order file costs the native compile and link only.
 *
 *   - a plain build, then a build with an order file, then one with the REVERSED file: the second and third report "early cache hit" and
 *     the program's functions land in the file's order in the binary each time (nm -n), with the output unchanged -- C and LLVM;
 *   - the positive controls: SCRIPTC_LAYOUT_EMIT_ORDER=1 (the emitters order the TU, as on zig cc) must MISS the cache for an order file
 *     the plain build never saw and must still order the binary and print the same output; SCRIPTC_LAYOUT_LINK_ORDER=0 likewise. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { linkerOrders, lldPresent, requireLinkOrder } from "./linker-orders.js";

const cli = join(import.meta.dirname, "../../packages/cli/dist/main.js");

requireLinkOrder();

export function define(backends: readonly ("c" | "llvm")[]): void {
describe.skipIf(!linkerOrders)("layout order applied by the linker", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-linkorder-test-"));
  const cache = join(dir, "cache");
  mkdirSync(cache);
  const entry = join(dir, "app.ts");
  writeFileSync(
    entry,
    `function ra(n: number): number { return n < 2 ? n : ra(n - 1) + ra(n - 2) + 1; }
function rb(n: number): number { return n < 2 ? n : rb(n - 1) + rb(n - 2) + 2; }
function rc(n: number): number { return n < 2 ? n : rc(n - 1) + rc(n - 2) + 3; }
console.log(ra(20), rb(20), rc(20));
`,
  );
  const fwd = join(dir, "fwd.txt");
  const rev = join(dir, "rev.txt");
  writeFileSync(fwd, "sc_f_ra\nsc_f_rb\nsc_f_rc\n");
  writeFileSync(rev, "sc_f_rc\nsc_f_rb\nsc_f_ra\n");
  const run = (args: string[], env: Record<string, string> = {}): { status: number | null; stderr: string } => {
    const r = spawnSync(process.execPath, [cli, ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 600_000,
      env: { ...process.env, SCRIPTC_NO_CACHE: "0", SCRIPTC_NO_BIN_CACHE: "0", SCRIPTC_CACHE_DIR: cache, ...env },
    });
    return { status: r.status, stderr: r.stderr };
  };
  const placed = (bin: string): string =>
    execFileSync("nm", ["-n", bin], { encoding: "utf8" })
      .split("\n")
      .map((l) => l.split(" ")[2] ?? "")
      .filter((n) => /^sc_f_r[abc]$/.test(n))
      .join(" ");
  const hit = /early cache hit/;

  // The lld lane: SCRIPTC_LAYOUT_FORCE_LLD=1 makes the driver pass over GNU ld's own option and link the ORDERED build with ld.lld.
  describe.skipIf(!lldPresent)("ordered build linked by ld.lld", () => {
    for (const backend of backends) {
      test(`lld, ${backend}: cache hit, binary follows the file, output unchanged, the plain build keeps its linker`, { timeout: 900_000 }, () => {
        const env = { SCRIPTC_LAYOUT_FORCE_LLD: "1" };
        const plain = join(dir, `lldplain.${backend}`);
        let r = run(["build", entry, "--backend", backend, "--no-layout-order", "-o", plain], env);
        expect(r.status, r.stderr).toBe(0);
        const want = execFileSync(plain, [], { encoding: "utf8" });
        expect(execFileSync("readelf", ["-p", ".comment", plain], { encoding: "utf8" })).not.toMatch(/LLD/);
        for (const [name, file, order] of [["fwd", fwd, "sc_f_ra sc_f_rb sc_f_rc"], ["rev", rev, "sc_f_rc sc_f_rb sc_f_ra"]] as const) {
          const bin = join(dir, `lld.${name}.${backend}`);
          r = run(["build", entry, "--backend", backend, "--layout-order", file, "-o", bin], env);
          expect(r.status, r.stderr).toBe(0);
          expect(r.stderr).toMatch(hit);
          expect(placed(bin)).toBe(order);
          expect(execFileSync(bin, [], { encoding: "utf8" })).toBe(want);
          expect(execFileSync("readelf", ["-p", ".comment", bin], { encoding: "utf8" })).toMatch(/LLD/); // positive control: lld did link it
        }
      });
    }
  });

  // The script lane: GNU ld with neither an ordering-file option nor lld in reach links with its own script, edited.
  for (const backend of backends) {
    test(`linker script, ${backend}: cache hit, binary follows the file, literals and output as before, the plain link line is untouched`, { timeout: 900_000 }, () => {
      const env = { SCRIPTC_LAYOUT_FORCE_SCRIPT: "1" };
      const plain = join(dir, `ldsplain.${backend}`);
      const argv = join(dir, `lds.${backend}.argv`);
      let r = run(["build", entry, "--backend", backend, "--no-layout-order", "-o", plain], { ...env, SCRIPTC_CC_ARGV: argv, SCRIPTC_NO_BIN_CACHE: "1" });
      expect(r.status, r.stderr).toBe(0);
      expect(readFileSync(argv, "utf8"), "a build without an order file never takes the script path").not.toMatch(/-Wl,-T,/);
      r = run(["build", entry, "--backend", backend, "--no-layout-order", "-o", plain], env);
      expect(r.status, r.stderr).toBe(0);
      const want = execFileSync(plain, [], { encoding: "utf8" });
      for (const [name, file, order] of [["fwd", fwd, "sc_f_ra sc_f_rb sc_f_rc"], ["rev", rev, "sc_f_rc sc_f_rb sc_f_ra"]] as const) {
        const bin = join(dir, `lds.${name}.${backend}`);
        r = run(["build", entry, "--backend", backend, "--layout-order", file, "-o", bin], env);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr).toMatch(hit);
        expect(r.stderr).not.toMatch(/could not be edited/);
        expect(readFileSync(`${bin}.layout.ld`, "utf8")).toMatch(/SECTIONS/); // positive control: the linker's whole script, not the ordering-file fragment
        expect(placed(bin)).toBe(order);
        expect(execFileSync(bin, [], { encoding: "utf8" })).toBe(want);
      }
    });

    test(`linker script, ${backend}: a script that cannot be edited is said once and the emitters order`, { timeout: 900_000 }, () => {
      // a clang found first on PATH that answers the script question with a script that holds neither section, and is the real one otherwise
      const fake = join(dir, `badcc.${backend}`);
      mkdirSync(fake);
      const real = execFileSync("sh", ["-c", "command -v clang"], { encoding: "utf8" }).trim();
      writeFileSync(join(fake, "clang"), `#!/bin/sh\nfor a in "$@"; do [ "$a" = "-Wl,--verbose" ] && { printf '====================\\nSECTIONS { }\\n====================\\n'; exit 0; }; done\nexec ${real} "$@"\n`, { mode: 0o755 });
      const bin = join(dir, `bad.${backend}`);
      const r = run(["build", entry, "--backend", backend, "--layout-order", rev, "-o", bin], { SCRIPTC_LAYOUT_FORCE_SCRIPT: "1", PATH: `${fake}:${process.env["PATH"]}` });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr.match(/could not be edited, the emitters order/g)?.length).toBe(1);
      expect(r.stderr).not.toMatch(hit);
      expect(placed(bin)).toBe("sc_f_rc sc_f_rb sc_f_ra");
    });
  }

  for (const backend of backends) {
    test(`an order file edited in place, same output path, is not served the previous binary, ${backend}`, { timeout: 900_000 }, () => {
      const bin = join(dir, `same.${backend}`);
      const file = join(dir, `same.${backend}.txt`);
      for (const names of [["ra", "rb", "rc"], ["rc", "rb", "ra"]]) {
        writeFileSync(file, names.map((n) => `sc_f_${n}\n`).join(""));
        const r = run(["build", entry, "--backend", backend, "--layout-order", file, "-o", bin]);
        expect(r.status, r.stderr).toBe(0);
        expect(placed(bin)).toBe(names.map((n) => `sc_f_${n}`).join(" "));
      }
    });
  }

  for (const backend of backends) {
    test(`linker script, ${backend}: a sanitized ordered build links, ordered or not, and never fails`, { timeout: 900_000 }, () => {
      const bin = join(dir, `san.${backend}`);
      const r = run(["build", entry, "--backend", backend, "--sanitize", "--layout-order", rev, "-o", bin], { SCRIPTC_LAYOUT_FORCE_SCRIPT: "1" });
      expect(r.status, r.stderr).toBe(0);
      expect(execFileSync(bin, [], { encoding: "utf8" })).toBe(execFileSync(join(dir, `ldsplain.${backend}`), [], { encoding: "utf8" }));
      expect(placed(bin)).toBe("sc_f_rc sc_f_rb sc_f_ra");
    });

    test(`linker script, ${backend}: a changed source file misses the early cache under the same order file`, { timeout: 900_000 }, () => {
      const project = join(dir, `changed.${backend}`);
      mkdirSync(project);
      writeFileSync(join(project, "tsconfig.json"), `{ "compilerOptions": { "strict": true, "module": "nodenext", "target": "esnext", "allowImportingTsExtensions": true, "noEmit": true } }\n`);
      writeFileSync(join(project, "package.json"), `{ "type": "module" }\n`);
      writeFileSync(join(project, "main.ts"), `import { word } from "./dep.ts";\nconsole.log(word());\n`);
      const bin = join(project, "app");
      // the unchanged build takes the other order file, so the binary cache cannot answer for the early cache
      for (const [word, order, cached] of [["one", rev, false], ["one", fwd, true], ["two", fwd, false]] as const) {
        writeFileSync(join(project, "dep.ts"), `export function word(): string { return "${word}"; }\n`);
        const r = run(["build", join(project, "main.ts"), "--backend", backend, "--layout-order", order, "-o", bin], { SCRIPTC_LAYOUT_FORCE_SCRIPT: "1" });
        expect(r.status, r.stderr).toBe(0);
        if (cached) expect(r.stderr).toMatch(hit);
        else expect(r.stderr).not.toMatch(hit);
        expect(execFileSync(bin, [], { encoding: "utf8" })).toBe(`${word}\n`);
      }
    });
  }

  for (const backend of backends) {
    // the user's flow in a tsconfig project: the instrumented build, the order file beside the entry and the linker's ordering file must not
    // read as changed sources to the ordered build
    test(`--pgo beside a tsconfig costs one frontend, ${backend}`, { timeout: 900_000 }, () => {
      const project = join(dir, `pgo.${backend}`);
      mkdirSync(project);
      writeFileSync(join(project, "tsconfig.json"), `{ "compilerOptions": { "strict": true, "module": "nodenext", "target": "esnext", "noEmit": true } }\n`);
      writeFileSync(join(project, "package.json"), `{ "type": "module" }\n`);
      writeFileSync(join(project, "main.ts"), readFileSync(entry, "utf8"));
      for (let i = 0; i < 2; i++) {
        const r = run(["build", join(project, "main.ts"), "--backend", backend, "--pgo-run", "{bin}", "--pgo-no-signal", "-o", join(project, "app")], /* the instrumented path: the one that compiles the program twice */ { SCRIPTC_LAYOUT_FORCE_SCRIPT: "1", SCRIPTC_NO_BIN_CACHE: "0", SCRIPTC_PGO_PLANT: "arch" });
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr, `run ${i + 1}`).toMatch(hit);
      }
    });
  }

  const tsconfigProject = (name: string): string => {
    const project = join(dir, name);
    mkdirSync(project);
    writeFileSync(join(project, "tsconfig.json"), `{ "compilerOptions": { "strict": true, "module": "nodenext", "target": "esnext", "allowImportingTsExtensions": true, "noEmit": true } }\n`);
    writeFileSync(join(project, "package.json"), `{ "type": "module" }\n`);
    return project;
  };

  // The early cache leaves the order file's name out of the directory listing, so the file's content must still reach the binary.
  for (const backend of backends) {
    for (const [lane, env] of [["linker", { SCRIPTC_LAYOUT_FORCE_SCRIPT: "1" }], ["emitters", { SCRIPTC_LAYOUT_EMIT_ORDER: "1" }]] as const) {
      test(`the order file beside a tsconfig entry added, edited, deleted, ${lane}, ${backend}: the binary follows it`, { timeout: 900_000 }, () => {
        const project = tsconfigProject(`follow.${lane}.${backend}`);
        writeFileSync(join(project, "main.ts"), readFileSync(entry, "utf8"));
        const order = join(project, "main.scriptc-order.txt");
        const bin = join(project, "app");
        const build = (): string => {
          const r = run(["build", join(project, "main.ts"), "--backend", backend, "-o", bin], env);
          expect(r.status, r.stderr).toBe(0);
          return r.stderr;
        };
        build();
        const plain = readFileSync(bin);
        const plainPlaced = placed(bin);
        for (const names of [["ra", "rb", "rc"], ["rc", "rb", "ra"], null, ["rb", "rc", "ra"]] as const) {
          if (names === null) rmSync(order);
          else writeFileSync(order, names.map((n) => `sc_f_${n}\n`).join(""));
          const stderr = build();
          if (names === null) {
            expect(placed(bin)).toBe(plainPlaced);
            expect(readFileSync(bin).equals(plain), "a deleted order file gives the plain binary").toBe(true);
          } else {
            expect(placed(bin)).toBe(names.map((n) => `sc_f_${n}`).join(" "));
            // the linker lane skips the frontend and relinks; the emitters' order is part of the key
            if (lane === "linker") expect(stderr).toMatch(hit);
            else expect(stderr).not.toMatch(hit);
          }
        }
      });
    }

    test(`only this entry's order file and this output's files are left out of the early cache's listing, ${backend}`, { timeout: 900_000 }, () => {
      const project = tsconfigProject(`names.${backend}`);
      writeFileSync(join(project, "main.ts"), `import { word } from "./main.scriptc-order.ts";\nconsole.log(word());\n`);
      const source = (word: string): void => writeFileSync(join(project, "main.scriptc-order.ts"), `export function word(): string { return "${word}"; }\n`);
      const bin = join(project, "app");
      const build = (word: string): string => {
        const r = run(["build", join(project, "main.ts"), "--backend", backend, "--no-layout-order", "-o", bin], {});
        expect(r.status, r.stderr).toBe(0);
        expect(execFileSync(bin, [], { encoding: "utf8" })).toBe(`${word}\n`);
        return r.stderr;
      };
      source("one");
      build("one");
      source("two");
      expect(build("two"), "a source that resembles the order file's name").not.toMatch(hit);
      for (const name of ["other.scriptc-order.txt", "main.scriptc-order.txt.bak", "app2.layout.ld", "app2.layout.sym", "app2.pgo-prof", "notes.txt"]) {
        writeFileSync(join(project, name), "x\n");
        expect(build("two"), name).not.toMatch(hit);
      }
      // the positive control: the exact generated names change nothing
      for (const name of ["main.scriptc-order.txt", "app.layout.ld", "app.layout.sym", "app.pgo-prof"]) {
        writeFileSync(join(project, name), "x\n");
        expect(build("two"), name).toMatch(hit);
      }
      source("three");
      expect(build("three")).not.toMatch(hit);
    });
  }

  for (const backend of backends) {
    test(`an order edit hits the early cache and the binary follows the file, ${backend}`, { timeout: 900_000 }, () => {
      const plain = join(dir, `plain.${backend}`);
      let r = run(["build", entry, "--backend", backend, "--no-layout-order", "-o", plain]);
      expect(r.status, r.stderr).toBe(0);
      const want = execFileSync(plain, [], { encoding: "utf8" });
      for (const [name, file, order] of [["fwd", fwd, "sc_f_ra sc_f_rb sc_f_rc"], ["rev", rev, "sc_f_rc sc_f_rb sc_f_ra"]] as const) {
        const bin = join(dir, `${name}.${backend}`);
        r = run(["build", entry, "--backend", backend, "--layout-order", file, "-o", bin]);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr, `${name}: the order file must not miss the cache`).toMatch(hit);
        expect(placed(bin)).toBe(order);
        expect(execFileSync(bin, [], { encoding: "utf8" })).toBe(want);
      }
    });

    test(`controls, ${backend}: emitter-side ordering misses the cache for an unseen order file and still orders`, { timeout: 900_000 }, () => {
      const want = execFileSync(join(dir, `plain.${backend}`), [], { encoding: "utf8" });
      for (const env of [{ SCRIPTC_LAYOUT_EMIT_ORDER: "1" }, { SCRIPTC_LAYOUT_LINK_ORDER: "0" }]) {
        const bin = join(dir, `ctl.${backend}.${Object.keys(env)[0]}`);
        const r = run(["build", entry, "--backend", backend, "--layout-order", rev, "-o", bin], env);
        expect(r.status, r.stderr).toBe(0);
        expect(r.stderr, JSON.stringify(env)).not.toMatch(hit);
        expect(placed(bin)).toBe("sc_f_rc sc_f_rb sc_f_ra");
        expect(execFileSync(bin, [], { encoding: "utf8" })).toBe(want);
      }
    });
  }
});
}
