// The training command a project states in its package.json ("scriptc": { "pgoRun" }): when a plain build runs it, when it never does.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const cli = join(import.meta.dirname, "../../packages/cli/dist/main.js");
const here = process.platform === "linux" && process.arch === "x64";

const SRC = `function twice(x: number): number {
  return x * 2;
}
console.log("DONE", twice(process.argv.length));
`;

describe.skipIf(!here)("the training command of package.json", () => {
  let dir = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "scriptc-pgoconf-"));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function project(name: string, scriptc: object | undefined, src = SRC, cached = false) {
    const sub = join(dir, name);
    mkdirSync(sub);
    const pkg = join(sub, "package.json");
    writeFileSync(pkg, `${JSON.stringify({ name, type: "module", ...(scriptc === undefined ? {} : { scriptc }) }, null, 4)}\n`);
    const entry = join(sub, "app.ts");
    writeFileSync(entry, src);
    const bin = join(sub, "app.bin");
    // Every program is compiled live (no early cache, no cached binary); the runtime objects stay in the lane's cache, so a build does not
    // recompile the runtime. A `cached` project has a cache of its own, with everything on.
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: join(dir, `home-${name}`), SCRIPTC_NO_BIN_CACHE: "1" };
    delete env["CI"];
    if (cached) {
      delete env["SCRIPTC_NO_CACHE"];
      delete env["SCRIPTC_NO_BIN_CACHE"];
      env["SCRIPTC_CACHE_DIR"] = join(dir, `cache-${name}`);
    }
    /** `answer`: what a person at the terminal types; undefined = there is no terminal. */
    const build = (answer?: string, args: string[] = [], file = entry) => {
      const r = spawnSync(process.execPath, [cli, "build", file, "-o", bin, ...args], {
        cwd: sub, env: { ...env, ...(answer === undefined ? {} : { SCRIPTC_PGO_TTY: "1" }) }, input: answer ?? "", encoding: "utf8", timeout: 600_000,
      });
      return { status: r.status, stderr: r.stderr };
    };
    return { sub, pkg, entry, bin, order: join(sub, "app.scriptc-order.txt"), build };
  }
  const run = (bin: string): string => execFileSync(bin, [], { encoding: "utf8" });
  const ran = /running the training command/;
  const asked = /Run it\? \[y\/N\]/;

  test("asked once per command text; a fresh file builds with no run; the answer is remembered", { timeout: 900_000 }, () => {
    const p = project("ask", { pgoRun: "{bin}" });
    let r = p.build("y\n");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(asked);
    expect(r.stderr).toMatch(ran);
    expect(existsSync(p.order), r.stderr).toBe(true);
    r = p.build("");
    expect(r.stderr).toMatch(/layout order applied/);
    expect(r.stderr).not.toMatch(/pgo: |Run it|running the training/);
    rmSync(p.order);
    r = p.build("");
    expect(r.stderr).not.toMatch(asked);
    expect(r.stderr).toMatch(ran);

    rmSync(p.order);
    writeFileSync(p.pkg, `{ "name": "ask", "type": "module", "scriptc": { "pgoRun": "{bin} again" } }\n`);
    r = p.build("n\n");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(asked);
    expect(r.stderr).not.toMatch(ran);
    r = p.build("y\n");
    expect(r.stderr).toMatch(/was declined on this machine/);
    expect(r.stderr).not.toMatch(asked);
    expect(existsSync(p.order)).toBe(false);
    expect(run(p.bin)).toMatch(/^DONE/);
  });

  test("without a terminal it does not run; --pgo-train allows one build only; --no-pgo-train never runs", { timeout: 900_000 }, () => {
    const p = project("noterm", { pgoRun: "{bin}" });
    let r = p.build();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/not run without a terminal/);
    expect(r.stderr).not.toMatch(ran);
    expect(existsSync(p.order)).toBe(false);
    r = p.build("y\n", ["--no-pgo-train"]);
    expect(r.stderr).not.toMatch(/Run it|running the training/);
    r = p.build(undefined, ["--pgo-train"]);
    expect(r.stderr).toMatch(ran);
    expect(existsSync(p.order), r.stderr).toBe(true);
    rmSync(p.order);
    r = p.build("n\n");
    expect(r.stderr, "--pgo-train was not remembered").toMatch(asked);
  });

  test("--pgo-run --save states the command and counts as the yes", { timeout: 900_000 }, () => {
    const p = project("save", undefined);
    let r = p.build(undefined, ["--pgo-run", "{bin}", "--save"]);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(p.pkg, "utf8"))).toEqual({ name: "save", type: "module", scriptc: { pgoRun: "{bin}" } });
    rmSync(p.order);
    r = p.build("");
    expect(r.stderr).not.toMatch(asked);
    expect(r.stderr).toMatch(ran);
  });

  test("a stale file is recorded again, once for the same command and sources", { timeout: 900_000 }, () => {
    const p = project("stale", { pgoRun: "{bin}" });
    expect(p.build("y\n").status).toBe(0);
    const stale = `# scriptc layout order: 40 functions\n# tier: last executed in epoch 0\n${Array.from({ length: 40 }, (_, i) => `sc_gone_${i}`).join("\n")}\n`;
    writeFileSync(p.order, stale);
    let r = p.build("");
    expect(r.stderr).toMatch(/already ran on these sources/);
    expect(r.stderr).not.toMatch(ran);
    writeFileSync(p.entry, `${SRC}console.log("more");\n`);
    r = p.build("");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/the order file is stale; running the training command/);
    expect(run(p.bin)).toMatch(/more/);
  });

  test("a training that fails gives the plain binary and is not paid again until a source changes", { timeout: 900_000 }, () => {
    const p = project("fails", { pgoRun: "sh -c 'exit 3' {bin}" });
    let r = p.build("y\n");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/the training run gave no order/);
    expect(run(p.bin)).toMatch(/^DONE/);
    expect(existsSync(p.order)).toBe(false);
    r = p.build("");
    expect(r.stderr).toMatch(/not run again until one of them changes/);
    expect(r.stderr).not.toMatch(ran);
    writeFileSync(p.entry, `${SRC}console.log("more");\n`);
    r = p.build("");
    expect(r.stderr).toMatch(ran);
    expect(run(p.bin)).toMatch(/more/);
  });

  test("a failed training is remembered when the cache answers the build too", { timeout: 900_000 }, () => {
    const p = project("cached", { pgoRun: "sh -c 'exit 3' {bin}" }, SRC, true);
    expect(p.build("y\n").stderr).toMatch(ran);
    const forced = p.build("", ["--pgo-train"]);
    expect(forced.stderr, "the cache answered it").toMatch(/early cache hit/);
    expect(forced.stderr).toMatch(ran);
    for (let i = 0; i < 2; i++) {
      const r = p.build("");
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toMatch(/not run again until one of them changes/);
      expect(r.stderr).not.toMatch(ran);
    }
    // the stale path: the same, with a file that no longer names the program
    writeFileSync(p.order, `# scriptc layout order: 40 functions\n# tier: last executed in epoch 0\n${Array.from({ length: 40 }, (_, i) => `sc_gone_${i}`).join("\n")}\n`);
    expect(p.build("", ["--pgo-train"]).status).toBe(0);
    expect(p.build("", ["--pgo-train"]).stderr).toMatch(/early cache hit/);
    for (let i = 0; i < 2; i++) {
      const r = p.build("");
      expect(r.stderr).toMatch(/already ran on these sources/);
      expect(r.stderr).not.toMatch(ran);
    }
    expect(run(p.bin)).toMatch(/^DONE/);
  });

  test("a training that never ends, its service down, ends at its timeout and leaves no process", { timeout: 900_000 }, () => {
    const p = project("hang", { pgoRun: `sh -c 'sleep 6173 & exec "$0" train' {bin}`, pgoTimeout: 5 },
      `if (process.argv.length > 2) setInterval(() => {}, 100);\nelse console.log("DONE");\n`);
    const r = p.build("y\n");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stderr).toMatch(/did not end within 5s/);
    expect(r.stderr, "one run only").not.toMatch(/instrumented build/);
    expect(run(p.bin)).toBe("DONE\n");
    expect(spawnSync("pgrep", ["-f", "sleep 6173"], { encoding: "utf8" }).stdout).toBe("");
    expect(spawnSync("pgrep", ["-f", `${p.bin}.pgo-prof`], { encoding: "utf8" }).stdout).toBe("");
  });

  test("a dependency's command is never run", { timeout: 900_000 }, () => {
    const p = project("dep", undefined);
    const dep = join(p.sub, "node_modules", "dep", "main.ts");
    mkdirSync(dirname(dep), { recursive: true });
    writeFileSync(join(dirname(dep), "package.json"), `{ "name": "dep", "type": "module", "scriptc": { "pgoRun": "{bin}" } }\n`);
    writeFileSync(dep, SRC);
    for (const file of [p.entry, dep]) {
      const r = p.build("y\n", [], file);
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).not.toMatch(/Run it|running the training/);
    }
  });

  test("a program that does not compile fails as it always does", { timeout: 900_000 }, () => {
    const p = project("broken", { pgoRun: "{bin}" }, `const x: number = "no";\n`);
    const r = p.build("y\n");
    expect(r.status).toBe(1);
    expect(r.stderr).not.toMatch(/gave no order/);
  });

  test("without a command, the option is mentioned once per project and only at a terminal", { timeout: 900_000 }, () => {
    const p = project("hint", undefined);
    const hint = /put that command in package\.json/;
    expect(p.build().stderr).not.toMatch(hint);
    expect(p.build("").stderr).toMatch(hint);
    const again = p.build("").stderr;
    expect(again).toMatch(/no layout order file/);
    expect(again).not.toMatch(hint);
  });
});
