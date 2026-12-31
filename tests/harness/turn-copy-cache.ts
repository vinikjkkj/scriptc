/* One compile cache a build setting and test file: the runtime is built once, not once a program. The settings change what is emitted, so
 * no two settings share one. */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made = new Map<string, string>();

export function cacheFor(setting: string): string {
  let dir = made.get(setting);
  if (dir === undefined) {
    dir = mkdtempSync(join(tmpdir(), "scriptc-turncopy-cache-"));
    made.set(setting, dir);
  }
  return dir;
}
