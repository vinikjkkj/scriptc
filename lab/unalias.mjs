// PROBE ONLY: rewrite the tree's tsconfig "paths" aliases to relative specifiers, as zapo's own build does with tsc-alias. The compiler
// does not read a project's "paths"; without this every file stops at the first import and nothing behind it is measured.
import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join, relative, dirname } from "node:path";
const tree = process.argv[2];
const paths = Object.entries(JSON.parse(readFileSync(join(tree, "tsconfig.json"), "utf8")).compilerOptions.paths);
const file = (p) => [`${p}.ts`, `${p}/index.ts`, p].find((c) => existsSync(c) && statSync(c).isFile());
function target(spec) {
  for (const [key, [to]] of paths) {
    const star = key.indexOf("*");
    if (star < 0 ? spec !== key : !spec.startsWith(key.slice(0, star))) continue;
    const hit = file(join(tree, star < 0 ? to : to.replace("*", spec.slice(star))));
    if (hit) return hit;
  }
  return null;
}
let files = 0, specs = 0;
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { if (e.name !== "node_modules") walk(p); continue; }
    if (!p.endsWith(".ts")) continue;
    const before = readFileSync(p, "utf8");
    const after = before.replace(/(\bfrom\s+|\bimport\s*\(\s*|^import\s+)(['"])([^'"\n]+)\2/gm, (all, lead, q, spec) => {
      const hit = target(spec);
      if (!hit) return all;
      specs++;
      let rel = relative(dirname(p), hit).replaceAll("\\", "/");
      if (!rel.startsWith(".")) rel = `./${rel}`;
      return `${lead}${q}${rel.replace(/\.ts$/, "")}${q}`;
    });
    if (after !== before) { writeFileSync(p, after); files++; }
  }
};
for (const d of ["src", "packages"]) walk(join(tree, d));
console.log(`unalias: ${specs} specifiers in ${files} files`);
