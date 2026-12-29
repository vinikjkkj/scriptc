import { afterEach, describe, expect, it } from "vitest";
import { anyNode, forEachNode, moduleUsesRegex, readingModule, type IrModule } from "../src/ir/nodes.js";

const moduleOf = (...body: object[]): IrModule => ({ functions: [{ name: "f", body }], classes: [] }) as unknown as IrModule;
const isLib = (fn: string) => (node: object): boolean => (node as { fn?: unknown }).fn === fn;
const add = (mod: IrModule, node: object): void => void (mod.functions[0]!.body as unknown as object[]).push(node);

describe("the shared node list of a module", () => {
  afterEach(() => void delete process.env["SCRIPTC_CHECK_MODULE_INDEX"]);

  it("answers as a walk does, in walk order", () => {
    const mod = moduleOf({ kind: "libCall", fn: "a", args: [{ kind: "libCall", fn: "b" }] }, { kind: "libCall", fn: "c" });
    const seen = (): string[] => {
      const fns: string[] = [];
      forEachNode(mod, (node) => void ((node as { fn?: string }).fn !== undefined && fns.push((node as { fn: string }).fn)));
      return fns;
    };
    process.env["SCRIPTC_CHECK_MODULE_INDEX"] = "1";
    expect(readingModule(mod, seen)).toEqual(seen());
    expect(readingModule(mod, seen)).toEqual(["a", "b", "c"]);
    expect(readingModule(mod, () => [anyNode(mod, isLib("b")), anyNode(mod, isLib("z"))])).toEqual([true, false]);
  });

  it("leaves a walk of another module alone", () => {
    const other = moduleOf({ kind: "regex" });
    expect(readingModule(moduleOf(), () => moduleUsesRegex(other))).toBe(true);
  });

  // The two planted faults: a write under the list, and the feature the stale list then misses.
  it("check mode fails on a write under the list", () => {
    process.env["SCRIPTC_CHECK_MODULE_INDEX"] = "1";
    const mod = moduleOf({ kind: "libCall", fn: "a" });
    expect(() => readingModule(mod, () => {
      anyNode(mod, isLib("a"));
      add(mod, { kind: "libCall", fn: "late" });
    })).toThrow("the module was changed");
  });

  it("check mode fails on a feature the list misses", () => {
    process.env["SCRIPTC_CHECK_MODULE_INDEX"] = "1";
    const mod = moduleOf({ kind: "libCall", fn: "a" });
    expect(() => readingModule(mod, () => {
      anyNode(mod, isLib("a"));
      add(mod, { kind: "regex" });
      return moduleUsesRegex(mod);
    })).toThrow("disagree");
  });

  it("does not check unless asked", () => {
    const mod = moduleOf({ kind: "libCall", fn: "a" });
    expect(readingModule(mod, () => {
      anyNode(mod, isLib("a"));
      add(mod, { kind: "regex" });
      return moduleUsesRegex(mod);
    })).toBe(false);
  });
});
