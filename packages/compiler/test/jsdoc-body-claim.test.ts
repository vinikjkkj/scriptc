/* A package compiled from its JS is typed by its JSDoc. Where the body itself takes other objects in a parameter's
 * position (ws takes its options where `protocols` is documented), a TypeScript program that passes one is valid: the
 * checker error is dropped AND the parameter lowers to the checked-dynamic value, so the object arrives whole. */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { compile } from "../src/index.js";

const LIB = `'use strict';

/**
 * @param {String} address
 * @param {(String|String[])} [protocols] Subprotocols
 * @param {Object} [options]
 */
function open(address, protocols, options) {
  if (protocols === undefined) {
    protocols = [];
  } else if (!Array.isArray(protocols)) {
    if (typeof protocols === 'object' && protocols !== null) {
      options = protocols;
      protocols = [];
    } else {
      protocols = [protocols];
    }
  }
  console.log(address, protocols.length, protocols.join('|'));
  if (options !== undefined) {
    console.log(options.deflate, options.timeout, options.name, typeof options.cb, Object.keys(options).join(','));
    if (options.cb) options.cb('called');
    options.seen = true;
  }
  return options;
}

/**
 * @param {(String|String[])} [protocols]
 */
function kind(protocols) {
  const arr = Array.isArray(protocols);
  if (typeof protocols === 'object') console.log('object', arr, JSON.stringify(protocols));
  else console.log(typeof protocols, protocols);
}

exports.open = open;
exports.kind = kind;
`;

const MAIN = `import { open, kind } from "claimpkg";

open("a");
open("b", "one");
open("c", ["two", "three"]);
const o = { deflate: false, timeout: 5, name: "n", cb: (s: string) => console.log("cb", s) };
open("d", o);
console.log((o as { seen?: boolean }).seen);
open("e", "four", { deflate: true, timeout: 7, name: "m" });
kind({ deflate: 1 });
kind("s");
kind(["x", "y"]);
kind();
`;

/** A package whose body keeps the claim: nothing drops the checker's error. */
const KEPT = `'use strict';

/** @param {(String|String[])} [protocols] */
function open(protocols) {
  console.log(protocols);
}

exports.open = open;
`;

interface Built { errors: string; run?: () => { status: number | null; stdout: string; stderr: string } }

async function build(files: Record<string, string>, entry: string, backend: "c" | "llvm" = "c"): Promise<Built> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-claim-"));
  await mkdir(join(dir, "node_modules", "claimpkg"), { recursive: true });
  await writeFile(join(dir, "node_modules", "claimpkg", "package.json"), `{"name":"claimpkg","version":"1.0.0","main":"index.js"}`);
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const prev = process.env["SCRIPTC_RC_AUDIT"];
  process.env["SCRIPTC_RC_AUDIT"] = "1";
  try {
    const res = await compile(join(dir, entry), { npmStatic: ["claimpkg"], outPath: join(dir, "out.exe"), outDir: dir, backend });
    if (!res.ok) return { errors: res.diagnostics.map((d) => d.message).join("\n") };
    return { errors: "", run: () => spawnSync(res.binaryPath!, [], { encoding: "utf8", timeout: 60_000 }) };
  } finally {
    if (prev === undefined) delete process.env["SCRIPTC_RC_AUDIT"];
    else process.env["SCRIPTC_RC_AUDIT"] = prev;
  }
}

const PACKAGE = "node_modules/claimpkg/index.js";

describe("a JSDoc claim the body contradicts", () => {
  test.each(["c", "llvm"] as const)("the object, string and array forms all arrive as in Node (%s)", async (backend) => {
    const built = await build({ [PACKAGE]: LIB, "main.ts": MAIN }, "main.ts", backend);
    expect(built.errors).toBe("");
    const r = built.run!();
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(
      [
        "a 0 ", "b 1 one", "c 2 two|three", "d 0 ", "false 5 n function deflate,timeout,name,cb", "cb called", "true",
        "e 1 four", "true 7 m undefined deflate,timeout,name", 'object false {"deflate":1}', "string s",
        'object true ["x","y"]', "undefined undefined", "",
      ].join("\n"),
    );
    expect(r.status).toBe(0);
  }, 600_000);

  test("control: a claim the body keeps still refuses the argument", async () => {
    const built = await build({ [PACKAGE]: KEPT, "main.ts": `import { open } from "claimpkg";\nopen({ deflate: 1 });\n` }, "main.ts");
    expect(built.errors).not.toBe("");
  }, 600_000);

  test("control: a function of the program's own TypeScript keeps its declared type", async () => {
    const own = `function open(protocols?: string | string[]) {\n  console.log(typeof protocols === "object");\n}\nopen({ deflate: 1 });\n`;
    expect((await build({ "main.ts": own }, "main.ts")).errors).toContain("deflate");
  }, 600_000);

  test("control: the program's own JavaScript is not a package, so its caller keeps the error", async () => {
    const lib = KEPT.replace("console.log(protocols);", "console.log(typeof protocols === 'object');");
    const built = await build({ "own.js": lib, "main.ts": `import { open } from "./own.js";\nopen({ deflate: 1 });\n` }, "main.ts");
    expect(built.errors).toContain("deflate");
  }, 600_000);
});
