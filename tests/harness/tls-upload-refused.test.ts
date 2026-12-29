/** A server, in a process of its own, refuses a large https upload while it is still being sent: the compiled client gets
 * the answer, as Node does. A peer in the same process cannot show this: it only reads between the client's turns. */
import { spawn, execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";
import { nodeStdout } from "./node-crash.js";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-refuse");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

test("an upload refused early is answered", async () => {
  const dir = holdScratch(join(repoRoot, "node_modules/.cache/scriptc-tests"), "tls-refuse");
  const server = spawn("node", [join(fixtures, "server.mjs")], { cwd: repoRoot, stdio: ["ignore", "pipe", "inherit"] });
  try {
    let out = "";
    const ports = await new Promise<string[]>((resolve) => server.stdout!.on("data", (c: Buffer) => {
      out += c.toString();
      const m = /^PORT (\d+) (\d+)$/m.exec(out);
      if (m) resolve([m[1]!, m[2]!]);
    }));
    /* A closing server resets what it has not read, and an answer can be lost behind the write that meets the reset: no
     * count is guaranteed, Node's is only printed (under load both it and the compiled client have answered as few as 2 of 12).
     * What is guaranteed is that the client reads while it writes: one that does not gets none of the twelve (0 of 12, C backend,
     * before a flush was bounded to 64 KB per writable event). */
    const answered = (out: string): number => out.split("\n").filter((l) => l.includes(" response 413")).length;
    const node = await nodeStdout([join(fixtures, "client.ts"), ...ports], { timeout: 60_000 });
    console.log(`node answered ${answered(node)} of 12`);
    for (const backend of ["c", "llvm"] as const) {
      const outPath = join(dir, exeName(`cli-${backend}`));
      const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: join(dir, backend), backend, sanitize });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      const out = execFileSync(outPath, ports, { encoding: "utf8", timeout: 60_000 });
      expect(answered(out), `${backend}\n${out}`).toBeGreaterThan(0);
    }
  } finally {
    server.kill();
  }
}, 600_000);
