/** A server, in a process of its own, refuses a large https upload while it is still being sent: the compiled client gets
 * the answer, as Node does. A peer in the same process cannot show this: it only reads between the client's turns. */
import { spawn, execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-refuse");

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
    /* A closing server resets what it has not read, and Node loses an answer to that now and then: its count is printed,
     * not asserted. The compiled client reads between its sends, so every one of the twelve uploads is answered. */
    const answered = (out: string): number => out.split("\n").filter((l) => l.includes(" response 413")).length;
    const node = execFileSync("node", [join(fixtures, "client.ts"), ...ports], { encoding: "utf8", timeout: 60_000 });
    console.log(`node answered ${answered(node)} of 12`);
    const counts: string[] = [];
    for (let i = 0; i < 20; i++) counts.push("node " + answered(execFileSync("node", [join(fixtures, "client.ts"), ...ports], { encoding: "utf8", timeout: 60_000 })));
    for (const backend of ["c", "llvm"] as const) {
      const outPath = join(dir, exeName(`cli-${backend}`));
      const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: join(dir, backend), backend });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      for (let i = 0; i < 40; i++) counts.push(backend + " " + answered(execFileSync(outPath, ports, { encoding: "utf8", timeout: 60_000 })));
    }
    expect(counts.filter((c) => !c.startsWith("node") && !c.endsWith(" 12")), counts.join(", ")).toEqual([]);
    console.log("LABCOUNTS", counts.join(", "));
  } finally {
    server.kill();
  }
}, 600_000);
