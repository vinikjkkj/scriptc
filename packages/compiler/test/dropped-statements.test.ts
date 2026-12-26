/* A body lowered under a speculative probe can outlive the probe, while the probe throws its diagnostics away. Here
 * an implicit-any method of an npm-static package is first lowered inside the listener probe of an untyped emitter
 * receiver: the refused statement used to vanish from a build that reported success. */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "../src/index.js";

const APP = `const EventEmitter = require('events');
const { listen } = require('boxpkg');

const e = new EventEmitter();
listen(e);
e.emit('ping', 1);
`;

const pkg = (statement: string): string => `'use strict';

class Box {
  run(x, label) {
    ${statement}
    console.log('ran', x, label);
  }
}

function listen(target) {
  target.on('ping', (n) => new Box().run(n, 'a'));
}

exports.listen = listen;
`;

async function build(statement: string): Promise<{ success: boolean; messages: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-dropped-"));
  await mkdir(join(dir, "node_modules", "boxpkg"), { recursive: true });
  await writeFile(join(dir, "node_modules", "boxpkg", "package.json"), `{"name":"boxpkg","version":"1.0.0","main":"index.js"}`);
  await writeFile(join(dir, "node_modules", "boxpkg", "index.js"), pkg(statement));
  await writeFile(join(dir, "main.cjs"), APP);
  const res = await compile(join(dir, "main.cjs"), { npmStatic: ["boxpkg"], outPath: join(dir, "out"), outDir: dir });
  return { success: res.ok, messages: res.ok ? [] : res.diagnostics.map((d) => d.message) };
}

describe("a statement refused inside a discarded probe", () => {
  test("refuses the build", async () => {
    const res = await build("console.log(typeof new FinalizationRegistry(() => {}));");
    expect(res.success).toBe(false);
    expect(res.messages.join("\n")).toContain("new FinalizationRegistry");
  }, 600_000);

  test("control: the same package without the refused statement builds", async () => {
    const res = await build("console.log('registry');");
    expect(res.messages).toEqual([]);
    expect(res.success).toBe(true);
  }, 600_000);
});
