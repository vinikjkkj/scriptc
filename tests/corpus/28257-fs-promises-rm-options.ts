// Corpus 28257: fs/promises rm with { recursive, force }: a missing path under force, a file, a tree, and the refusals Node makes.
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";

async function main(): Promise<void> {
  const dir: string = mkdtempSync(tmpdir() + "/w28257-");
  await rm(dir + "/missing", { force: true });
  console.log("forced");
  await rm(dir + "/missing", { force: false }).catch((e: unknown) => console.log("missing", (e as NodeJS.ErrnoException).code));
  writeFileSync(dir + "/f", "x");
  await rm(dir + "/f", { force: true });
  console.log("file", existsSync(dir + "/f"));
  mkdirSync(dir + "/d");
  writeFileSync(dir + "/d/in", "y");
  await rm(dir + "/d", { recursive: true });
  console.log("tree", existsSync(dir + "/d"));
  await rm(dir, { recursive: true, force: true });
  console.log("all", existsSync(dir));
}
void main();
