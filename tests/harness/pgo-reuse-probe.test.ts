/* LAB ONLY: does the ordered build of --pgo reuse the instrumented build's lowering? Prints what the cache saw. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

const cli = join(import.meta.dirname, "../../packages/cli/dist/main.js");
const SRC = `function steady(x: number): number {
  return x * 3 + 1;
}
console.log("ready");
let acc = 0;
for (let i = 0; i < 3000000; i++) acc = (acc + steady(i)) % 1000003;
console.log("done", acc);
`;

test("pgo reuse probe", () => {
  const apt = spawnSync("sudo", ["apt-get", "install", "-y", "lld"], { encoding: "utf8" });
  console.log("CRTOOL apt", apt.status, apt.stdout.split("\n").at(-2));
  for (const tool of [["ld", "--version"], ["ld.lld", "--version"], ["clang", "--version"]]) {
    const r = spawnSync(tool[0]!, tool.slice(1), { encoding: "utf8" });
    console.log("CRTOOL", tool[0], r.error ? r.error.message : r.stdout.split("\n")[0]);
  }
  for (const backend of ["c", "llvm"]) {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-pgoreuse-"));
    writeFileSync(join(dir, "app.ts"), SRC);
    const env: NodeJS.ProcessEnv = { ...process.env, CRCACHE: "1", SCRIPTC_CACHE_DIR: join(dir, "cache") };
    delete env["SCRIPTC_NO_CACHE"];
    delete env["SCRIPTC_NO_BIN_CACHE"];
    console.log("CRENV", Object.keys(process.env).filter((n) => n.startsWith("SCRIPTC_")).join(","));
    for (const args of [["--pgo-run", "{bin}", "--pgo-no-signal"], []]) {
      const start = Date.now();
      const r = spawnSync(process.execPath, [cli, "build", "app.ts", "--backend", backend, "-o", "app.bin", ...args], { cwd: dir, env, encoding: "utf8" });
      console.log(`CRRUN ${backend} ${args.length > 0 ? "pgo" : "plain-after"} status=${r.status} ms=${Date.now() - start}`);
      console.log(r.stderr.split("\n").filter((l) => /CRCACHE|pgo:|early cache/.test(l)).join("\n"));
    }
    console.log("CROUT", execFileSync(join(dir, "app.bin"), { encoding: "utf8" }).trim());
  }
}, 900000);
