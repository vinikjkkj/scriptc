/* A union that cannot collapse to the checked-dynamic tree keeps `Blob` as an inert arm only while nothing in the program can
 * make a Blob (programConstructsBlob). A maker the rule misses would hand that arm a real value, so each spelling must refuse. */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "../src/index.js";

const UNION = `type Value = string | number | null | Blob | Uint8Array | Value[] | { [key: string]: Value };
function show(v: Value): string {
  if (v === null) return "null";
  if (v instanceof Uint8Array) return "u:" + v.length;
  if (Array.isArray(v)) return "[" + v.map(show).join(",") + "]";
  if (v instanceof Blob) return "blob";
  return "other";
}
`;

async function build(tail: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-blobarm-"));
  await writeFile(join(dir, "main.ts"), UNION + tail);
  const res = await compile(join(dir, "main.ts"), { outPath: join(dir, "out"), outDir: dir });
  return res.ok ? [] : res.diagnostics.map((d) => d.message);
}

describe("the inert Blob arm", () => {
  test("is kept when the program only tests for Blob and names properties after it", async () => {
    const messages = await build(`const rec: { blob: string; File: number } = { blob: "b", File: 1 };
console.log(show([rec.blob, rec.File]), typeof Blob);
`);
    expect(messages).toEqual([]);
  }, 600_000);

  test.each([
    ["new Blob", `console.log(show([new Blob(["x"])]));`],
    ["a node:buffer namespace", `import * as buf from "node:buffer";\nconsole.log(show([new buf.Blob(["x"])]));`],
    ["a required binding", `const { Blob: B } = require("buffer");\nconsole.log(show([new B(["x"])]));`],
    ["globalThis", `console.log(show([new globalThis["Blob"](["x"])]));`],
  ])("is dropped, and the union refused, after %s", async (_what, tail) => {
    const messages = await build(tail + "\n");
    expect(messages.join("\n")).toContain("values of type 'Value' cannot be compiled");
  }, 600_000);
});
