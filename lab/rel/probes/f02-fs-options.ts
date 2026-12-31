import { mkdir, writeFile, appendFile, rm, readFile } from "node:fs/promises";
import { existsSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
async function main() {
  const d = join(tmpdir(), "rel-fs-" + process.pid);
  await mkdir(join(d, "sub"), { recursive: true });
  await writeFile(join(d, "sub", "a"), "one", { flag: "w", encoding: "utf8" });
  await appendFile(join(d, "sub", "a"), "two", { encoding: "utf8" });
  writeFileSync(join(d, "b"), "three", { mode: 0o600 });
  console.log(await readFile(join(d, "sub", "a"), "utf8"), readFileSync(join(d, "b"), "utf8"));
  await rm(d, { recursive: true, force: true });
  console.log(existsSync(d));
}
void main();
