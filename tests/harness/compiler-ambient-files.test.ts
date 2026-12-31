/* The compiler's own ambient files are not an npm package's, wherever the compiler is installed; a package's folder of
 * the same name still is. The installed form itself is rehearsed by scripts/release-dry-run.mjs. */
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { packageNameOfPath } from "../../packages/compiler/src/frontend/npm.js";
import { isNodeModulesPath } from "../../packages/compiler/src/frontend/resolve.js";
import { isCompilerAmbientFile, npmPackageNameOf } from "../../packages/compiler/src/frontend/shared.js";

const ambient = fileURLToPath(new URL("../../packages/compiler/ambient", import.meta.url));

describe("the compiler's own ambient files", () => {
  test("every one of them is the compiler's, under any name", () => {
    for (const name of ["node-https-agent.ts", "scriptc.d.ts", "a-port-not-written-yet.ts"]) {
      expect(isCompilerAmbientFile(join(ambient, name))).toBe(true);
    }
  });

  test("reached through a link under node_modules, still the compiler's", () => {
    const root = mkdtempSync(join(tmpdir(), "scriptc-ambient-"));
    try {
      const link = join(root, "node_modules", "@scriptc", "compiler");
      mkdirSync(join(link, ".."), { recursive: true });
      symlinkSync(join(ambient, ".."), link, "junction");
      const through = join(link, "ambient", "node-http-agent.ts");
      expect(isCompilerAmbientFile(through)).toBe(true);
      expect(packageNameOfPath(through)).toBe(null);
      expect(npmPackageNameOf(through)).toBe(null);
      expect(isNodeModulesPath(through)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a package with a folder called ambient stays a package", () => {
    const root = mkdtempSync(join(tmpdir(), "scriptc-ambient-"));
    try {
      const dir = join(root, "node_modules", "has-ambient", "ambient");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "a.js");
      writeFileSync(file, "export const a = 1;\n");
      expect(isCompilerAmbientFile(file)).toBe(false);
      expect(packageNameOfPath(file)).toBe("has-ambient");
      expect(npmPackageNameOf(file)).toBe("has-ambient");
      expect(isNodeModulesPath(file)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
