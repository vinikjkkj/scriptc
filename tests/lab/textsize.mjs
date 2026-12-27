// textsize.mjs <label> (LAB): .text virtual size of the two programs tests/harness/regex.test.ts weighs, built with the checked out compiler.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.cwd();
const { compile } = await import(pathToFileURL(resolve(root, "packages/compiler/dist/index.js")).href);
const programs = {
  plain: `console.log("hello", "world");\n`,
  regex: `console.log("a-b c".replace(/[-\\s]/g, "_"), /\\p{L}+/u.test("h\u00e9llo"));\n`,
};
// every section: virtual size / raw size on disk, then the file size
const sections = (p) => {
  const b = readFileSync(p);
  const pe = b.readUInt32LE(0x3c);
  let s = pe + 24 + b.readUInt16LE(pe + 20);
  const out = [];
  for (let i = 0; i < b.readUInt16LE(pe + 6); i++, s += 40) out.push(`${b.toString("latin1", s, s + 8).replace(/\0+$/, "")}:${b.readUInt32LE(s + 8)}/${b.readUInt32LE(s + 16)}`);
  return `file:${b.length} symbols:${b.readUInt32LE(pe + 12)} ${out.join(" ")}`;
};
const out = [];
for (const [name, source] of Object.entries(programs)) {
  const dir = join(root, "node_modules/.cache/textsize", process.argv[2], name);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `size-${name}.ts`);
  writeFileSync(file, source);
  const r = await compile(file, { outPath: join(dir, `size-${name}.exe`), outDir: dir, sanitize: false, backend: "c" });
  if (!r.ok) throw new Error(r.diagnostics.map((d) => d.message).join("\n"));
  out.push(`${name}[${sections(r.binaryPath)}]`);
}
console.log(`TEXTSIZE ${process.argv[2]} ${out.join(" ")}`);
