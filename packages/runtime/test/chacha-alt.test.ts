import { execFile } from "node:child_process";
import { createCipheriv } from "node:crypto";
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

// scriptc replaces mbedTLS's ChaCha20 and Poly1305 on x86-64. test_chacha_alt.c holds them against mbedTLS's own on random inputs,
// with the widest path the CPU has, without AVX-512 and without AVX2, and its AEAD cases are sealed again with Node.
const variants: [string, string[]][] = [["widest", []], ["avx2", ["-DSCR_CHACHA_NO_AVX512"]], ["ssse3", ["-DSCR_CHACHA_NO_AVX2"]]];
const bin = (name: string): string => join(testDir, "build", `test_chacha_alt_${name}${exeSuffix}`);

beforeAll(async () => {
  await mkdir(join(testDir, "build"), { recursive: true });
  const library = (await readdir(join(mbedtls, "library"))).filter((n) => n.endsWith(".c")).map((n) => join(mbedtls, "library", n));
  for (const [name, flags] of variants) {
    await ccCompile([
      "-std=c11", "-O2", ...flags,
      "-I", join(mbedtls, "include"), "-I", join(mbedtls, "library"), "-I", alt,
      '-DMBEDTLS_USER_CONFIG_FILE="scr_mbedtls_config.h"',
      "-o", bin(name),
      join(testDir, "test_chacha_alt.c"), join(testDir, "test_chacha_ref.c"),
      join(alt, "scr_chacha_alt.c"), join(alt, "scr_poly1305_alt.c"), join(alt, "scr_gcm_alt.c"), join(alt, "scr_gcm_orig.c"),
      ...library,
      ...(process.platform === "win32" ? ["-lbcrypt"] : []),
    ]);
  }
}, 600_000);

test.each(variants)("tls chacha20-poly1305 (%s): mbedTLS's own code and Node on random inputs", async (name) => {
  const { stdout } = await execFileAsync(bin(name), [], { maxBuffer: 1 << 26 });
  const lines = stdout.trim().split(/\r?\n/);
  expect(lines.at(-1)).toBe("chacha ok");
  /* which path ran: without this a runner that lacks AVX-512 would prove nothing about it */
  console.log(name, lines.find((l) => l.startsWith("PATH ")));
  if (name === "ssse3") expect(lines).toContain("PATH 128");
  let cases = 0;
  for (const line of lines) {
    if (!line.startsWith("CASE ")) continue;
    const [key, nonce, aad, plain, sealed, tag] = line.slice(5).split(" ").map((h) => Buffer.from(h.replace(".", ""), "hex"));
    const c = createCipheriv("chacha20-poly1305", key!, nonce!, { authTagLength: 16 });
    c.setAAD(aad!, { plaintextLength: plain!.length });
    expect(Buffer.concat([c.update(plain!), c.final()]).equals(sealed!)).toBe(true);
    expect(c.getAuthTag().equals(tag!)).toBe(true);
    cases++;
  }
  expect(cases).toBe(400);
}, 120_000);
