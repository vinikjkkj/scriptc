/* A package published with assignment semantics for class fields has no statement for a field without an initializer, so a
 * redeclared inherited field must not be reset to undefined when its source is compiled. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { publishesFieldsAsAssignments } from "../src/frontend/provenance.js";

const root = mkdtempSync(join(tmpdir(), "scr-class-fields-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const file = (path: string, text: unknown): string => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), JSON.stringify(text));
  return join(root, path);
};
const sourceOf = (name: string, compilerOptions: Record<string, unknown>): string => {
  file(`${name}/tsconfig.json`, { compilerOptions });
  return file(`${name}/src/index.ts`, "");
};

describe("publishesFieldsAsAssignments", () => {
  test("a target below ES2022 assigns, ES2022 and ESNext define, and the flag overrides both", () => {
    expect(publishesFieldsAsAssignments(sourceOf("old", { target: "ES2020" }))).toBe(true);
    expect(publishesFieldsAsAssignments(sourceOf("new", { target: "ES2022" }))).toBe(false);
    expect(publishesFieldsAsAssignments(sourceOf("next", { target: "ESNext" }))).toBe(false);
    expect(publishesFieldsAsAssignments(sourceOf("flag", { target: "ES2020", useDefineForClassFields: true }))).toBe(false);
    expect(publishesFieldsAsAssignments(sourceOf("off", { target: "ESNext", useDefineForClassFields: false }))).toBe(true);
  });

  test("follows extends into a config package beside the packages", () => {
    file("mono/packages/tsconfig/base.json", { compilerOptions: { target: "ES2020" } });
    file("mono/packages/agent/tsconfig.json", { extends: "tsconfig/base.json" });
    expect(publishesFieldsAsAssignments(file("mono/packages/agent/src/index.ts", ""))).toBe(true);
  });

  test("a config that names no target says nothing", () => {
    expect(publishesFieldsAsAssignments(sourceOf("silent", { strict: true }))).toBe(false);
  });
});
