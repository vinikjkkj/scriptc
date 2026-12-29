import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const dir = mkdtempSync(tmpdir() + "/ud-");
const either: string | Uint8Array = process.argv.length > 100 ? "text" : new Uint8Array([9, 8]);
console.log(typeof either);
function save(data: string | Uint8Array): void {
  writeFileSync(dir + "/f", data);
  console.log(readFileSync(dir + "/f").toString("hex"));
}
save(either);
save("ab");
writeFileSync(dir + "/f", either);
console.log(readFileSync(dir + "/f").toString("hex"));
rmSync(dir, { recursive: true, force: true });
