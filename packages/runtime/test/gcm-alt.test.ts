import { execFile } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, expect, test } from "vitest";
import { ccCompile, exeSuffix } from "./cc.js";

const execFileAsync = promisify(execFile);
const testDir = dirname(fileURLToPath(import.meta.url));
const mbedtls = join(testDir, "../vendor/mbedtls");
const alt = join(testDir, "../src/mbedtls-alt");

// scriptc replaces mbedTLS's GCM on x86-64 (MBEDTLS_GCM_ALT). test_gcm_alt.c holds it against the original gcm.c, once with the
// AES-NI path and once with the CPU probe forced off, which must hand every call back to gcm.c.
const variants: [string, string[]][] = [["aesni", []], ["nocpu", ["-DSCR_GCM_ALT_TEST_NO_CPU"]]];
const bin = (name: string): string => join(testDir, "build", `test_gcm_alt_${name}${exeSuffix}`);

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  const library = (await readdir(join(mbedtls, "library"))).filter((n) => n.endsWith(".c")).map((n) => join(mbedtls, "library", n));
  for (const [name, flags] of variants) {
    await ccCompile([
      "-std=c11", "-O1", ...flags,
      "-I", join(mbedtls, "include"), "-I", join(mbedtls, "library"), "-I", alt,
      '-DMBEDTLS_USER_CONFIG_FILE="scr_mbedtls_config.h"',
      "-o", bin(name),
      join(testDir, "test_gcm_alt.c"), join(alt, "scr_gcm_alt.c"), join(alt, "scr_gcm_orig.c"),
      // the config replaces ChaCha20 and Poly1305 too
      join(alt, "scr_chacha_alt.c"), join(alt, "scr_poly1305_alt.c"),
      ...library,
      ...(process.platform === "win32" ? ["-lbcrypt"] : []),
    ]);
  }
}, 600_000);

test.each(variants)("tls gcm (%s): mbedTLS's self test and the original gcm.c on random inputs", async (name) => {
  const { stdout } = await execFileAsync(bin(name), []);
  expect(stdout.trim()).toBe("gcm ok");
});
