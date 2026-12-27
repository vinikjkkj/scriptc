import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { compile } from "@scriptc/compiler";
import { expect, test } from "vitest";

const run = promisify(execFile);
const dir = resolve(__dirname, "../fixtures/node-types");

test("lab: sockets still alive after their requests ended", async () => {
  const entry = join(dir, "lab-tlscount.mts");
  const pre = pathToFileURL(join(dir, "lab-sockpre.mjs")).href;
  const before = (err: string): string => err.slice(0, err.indexOf("CHECK")).split("\n").filter((l) => l.startsWith("SOCKLIVE")).slice(-1)[0] ?? "none";
  for (const backend of ["c", "llvm"] as const) {
    const out = mkdtempSync(join(tmpdir(), `scriptc-sockcount-${backend}-`));
    const r = await compile(entry, { outPath: join(out, "p"), outDir: out, backend });
    expect(r.ok, r.ok ? "" : JSON.stringify(r.diagnostics)).toBe(true);
    if (!r.ok) return;
    for (const mode of ["none", "socket", "req", "request"]) {
      const env = { ...process.env, LAB_MODE: mode, SCR_LAB_LIVE: "1" };
      const native = await run(r.binaryPath, [], { env, maxBuffer: 1 << 26 });
      console.log(`LABCOUNT ${backend} ${mode} native ${before(native.stderr)}`);
      if (backend === "c") {
        const node = await run(process.execPath, ["--no-warnings", "--import", pre, entry], { env });
        console.log(`LABCOUNT node ${mode} ${before(node.stderr)}`);
      }
    }
  }
}, 900_000);
