/* A package compiled from its JS is typed by its JSDoc. Where the body itself takes other objects in a parameter's
 * position (ws takes its options where `protocols` is documented), a TypeScript program that passes one is valid. */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "../src/index.js";

const lib = (body: string): string => `'use strict';

/**
 * @param {(String|String[])} [protocols] Subprotocols
 */
function open(protocols) {
  ${body}
}

exports.open = open;
`;

async function build(body: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-claim-"));
  await mkdir(join(dir, "node_modules", "claimpkg"), { recursive: true });
  await writeFile(join(dir, "node_modules", "claimpkg", "package.json"), `{"name":"claimpkg","version":"1.0.0","main":"index.js"}`);
  await writeFile(join(dir, "node_modules", "claimpkg", "index.js"), lib(body));
  await writeFile(join(dir, "main.ts"), `import { open } from "claimpkg";\nopen({ deflate: false });\n`);
  const res = await compile(join(dir, "main.ts"), { npmStatic: ["claimpkg"], outPath: join(dir, "out"), outDir: dir });
  return res.ok ? [] : res.diagnostics.map((d) => d.message);
}

describe("a JSDoc claim the body contradicts", () => {
  test("does not refuse the program's argument", async () => {
    expect(await build("console.log(typeof protocols === 'object' ? 'options' : 'protocols');")).toEqual([]);
  }, 600_000);

  test("control: a claim the body keeps still refuses it", async () => {
    expect((await build("console.log(protocols);")).length).toBeGreaterThan(0);
  }, 600_000);
});
