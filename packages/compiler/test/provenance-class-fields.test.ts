/* A package published with assignment semantics for class fields has no statement for a field without an initializer, so a
 * redeclared inherited field must not be reset to undefined when its source is compiled. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { provenanceTreeRoot, publishesFieldsAsAssignments } from "../src/frontend/provenance.js";

const root = mkdtempSync(join(tmpdir(), "scr-class-fields-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const file = (path: string, text: unknown): string => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), JSON.stringify(text));
  return join(root, path);
};
const sourceOf = (name: string, compilerOptions: Record<string, unknown>, build = "tsc"): [string, string] => {
  file(`${name}/package.json`, { scripts: { build } });
  file(`${name}/tsconfig.json`, { compilerOptions });
  return [join(root, name), join(root, name)];
};
const asks = (dirs: [string, string]): boolean => publishesFieldsAsAssignments(...dirs);

describe("publishesFieldsAsAssignments", () => {
  test("a target below ES2022 assigns, ES2022 and ESNext define, and the flag overrides both", () => {
    expect(asks(sourceOf("old", { target: "ES2020" }))).toBe(true);
    expect(asks(sourceOf("new", { target: "ES2022" }))).toBe(false);
    expect(asks(sourceOf("next", { target: "ESNext" }))).toBe(false);
    expect(asks(sourceOf("flag", { target: "ES2020", useDefineForClassFields: true }))).toBe(false);
    expect(asks(sourceOf("off", { target: "ESNext", useDefineForClassFields: false }))).toBe(true);
  });

  test("follows extends into a config package beside the packages", () => {
    file("mono/packages/tsconfig/base.json", { compilerOptions: { target: "ES2020" } });
    file("mono/packages/agent/tsconfig.json", { extends: "tsconfig/base.json" });
    file("mono/packages/agent/package.json", { scripts: { build: "tsc" } });
    expect(asks([join(root, "mono/packages/agent"), join(root, "mono")])).toBe(true);
    // Nothing above the checkout is the package's.
    file("outer/tsconfig/base.json", { compilerOptions: { target: "ES2020" } });
    file("outer/tree/tsconfig.json", { extends: "tsconfig/base.json" });
    file("outer/tree/package.json", { scripts: { build: "tsc" } });
    expect(asks([join(root, "outer/tree"), join(root, "outer/tree")])).toBe(false);
  });

  test("reads the config the build names, and says nothing for a build that is not tsc", () => {
    const dirs = sourceOf("split", { target: "ES2020" }, "tsc -p tsconfig.build.json");
    file("split/tsconfig.build.json", { compilerOptions: { target: "ES2022" } });
    expect(asks(dirs)).toBe(false);
    expect(asks(sourceOf("bundled", { target: "ES2020" }, "tsup"))).toBe(false);
    expect(asks(sourceOf("silent", { strict: true }))).toBe(false);
  });

  test("the checkout root is the directory the commit names", () => {
    expect(provenanceTreeRoot(join(root, "abc123/packages/a"), "abc123")).toBe(join(root, "abc123"));
    expect(provenanceTreeRoot(join(root, "fixture/a"), "abc123")).toBe(join(root, "fixture/a"));
  });
});
