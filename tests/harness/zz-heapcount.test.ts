/* LAB: the number of trim windows of tests/fixtures/heap-trim/churn.ts, ten runs, plain and sanitized. Always passes. */
import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "vitest";
import { compile } from "@scriptc/compiler";
import { exeName } from "./exe.js";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");

test("window counts", async () => {
  for (const sanitize of [false, true]) {
    const dir = join(repoRoot, "node_modules/.cache/scriptc-tests", `heapcount-${sanitize ? "san" : "plain"}`);
    mkdirSync(dir, { recursive: true });
    const r = await compile(join(repoRoot, "tests/fixtures/heap-trim/churn.ts"), { outPath: join(dir, exeName("churn")), outDir: dir, sanitize });
    if (!r.ok) throw new Error(r.diagnostics.map((d) => d.message).join("\n"));
    for (const trim of ["50", "0"]) {
      const windows: number[] = [], drops: number[] = [], ms: number[] = [];
      for (let i = 0; i < 10; i++) {
        const t0 = Date.now();
        const { stderr } = await execFileAsync(r.binaryPath, [], {
          encoding: "utf8", timeout: 180_000, maxBuffer: 32 * 1024 * 1024,
          env: { ...process.env, SCR_HEAP_TRIM_MS: trim, SCR_HEAP_TRIM_STAT: "1", SCR_TEXT_DROP_STAT: "1", CHURN_BLOCKS: "20000", CHURN_TAIL_MS: "1200" },
        });
        ms.push(Date.now() - t0);
        windows.push(stderr.split("\n").filter((l) => l.startsWith("[heaptrim] window")).length);
        drops.push(stderr.split("\n").filter((l) => l.startsWith("[textdrop] drop #")).length);
      }
      process.stdout.write(`HEAPCOUNT ${sanitize ? "san" : "plain"} trim=${trim} windows=${windows.join(",")} textdrops=${drops.join(",")} ms=${ms.join(",")}\n`);
    }
  }
}, 900_000);
