/** A server, in a process of its own, refuses a large https upload while it is still being sent: the compiled client gets
 * the answer, as Node does. A peer in the same process cannot show this: it only reads between the client's turns. */
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";
import { holdScratch } from "./scratch-lease.mjs";

const repoRoot = join(import.meta.dirname, "../..");
const fixtures = join(repoRoot, "tests/fixtures/tls-refuse");
const run = promisify(execFile);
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
    /* A closing server resets what it has not read, and Node loses an answer to that now and then: its count is printed,
     * not asserted. The compiled client reads between its sends, so every one of the twelve uploads is answered. */
    const answered = (out: string): number => out.split("\n").filter((l) => l.includes(" response 413")).length;
    const counts: string[] = [];
    const missed: string[] = [];
    const arm = async (name: string, file: string, args: string[]): Promise<void> => {
      for (let batch = 0; batch < 5; batch++) {
        await Promise.all(Array.from({ length: 8 }, async () => {
          let text: string;
          try {
            text = (await run(file, args, { encoding: "utf8", timeout: 240_000, maxBuffer: 1 << 26 })).stdout;
          } catch (err) {
            const e = err as { code?: unknown; signal?: unknown; stdout?: string; stderr?: string };
            text = e.stdout ?? "";
            missed.push(`${name} exit ${String(e.code)} ${String(e.signal)} ${(e.stderr ?? "").slice(0, 1500)}`);
          }
          counts.push(`${name} ${answered(text)}`);
          for (const l of text.split("\n")) if (l.includes(" lost ")) missed.push(`${name} ${l}`);
        }));
      }
    };
    await arm("node", "node", [join(fixtures, "client.ts"), ...ports]);
    for (const backend of ["c", "llvm"] as const) {
      const outPath = join(dir, exeName(`cli-${backend}`));
      const result = await compile(join(fixtures, "client.ts"), { outPath, outDir: join(dir, backend), backend, sanitize });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      await arm(backend, outPath, ports);
    }
    console.log("LABCOUNTS", sanitize ? "san" : "plain", counts.join(", "));
    console.log("LABMISSED", missed.length, missed.slice(0, 60).join(" | "));
    expect(counts.filter((c) => !c.startsWith("node") && !c.endsWith(" 12"))).toEqual([]);
  } finally {
    server.kill();
  }
}, 1_500_000);
