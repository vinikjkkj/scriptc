import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { appendFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
const dir: string = mkdtempSync(tmpdir() + "/nt-");
async function main(): Promise<void> {
  console.log(typeof statSync(dir).ino);
  await writeFile(dir + "/a", "x", { encoding: "utf8", mode: 0o600 });
  await appendFile(dir + "/a", "y", { encoding: "utf8" });
  writeFileSync(dir + "/b", "aGk=", { encoding: "base64" });
  console.log((statSync(dir + "/a").mode & 0o777).toString(8), readFileSync(dir + "/a", "utf8"), readFileSync(dir + "/b", "utf8"));
  await rm(dir + "/a", { force: true });
  rmSync(dir, { recursive: true, force: true });
}
void main();
