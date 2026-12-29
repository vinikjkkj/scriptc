/* Whether an ordered build on this host has a linker able to apply the order file: the question the driver asks (cc.ts detectLayoutLinkKind), its own
 * fallbacks for a GNU ld without an ordering option (ld.lld, else the linker's own script) included. The CI job that must run these tests sets SCRIPTC_TEST_REQUIRE_LINK_ORDER=1, and
 * requireLinkOrder turns a host that cannot order into a failure there instead of a skip. */
import { execFileSync } from "node:child_process";
import { expect, test } from "vitest";

export const lldPresent = ((): boolean => {
  try {
    execFileSync("ld.lld", ["--version"]);
    return true;
  } catch {
    return false;
  }
})();

export const linkerOrders = ((): boolean => {
  if (process.platform !== "linux") return false;
  try {
    const ld = execFileSync("clang", ["-print-prog-name=ld"], { encoding: "utf8" }).trim() || "ld";
    const help = execFileSync(ld, ["--help"], { encoding: "utf8" });
    return help.includes("--section-ordering-file") || help.includes("--symbol-ordering-file") || lldPresent || execFileSync(ld, ["--version"], { encoding: "utf8" }).startsWith("GNU ld ");
  } catch {
    return false;
  }
})();

export function requireLinkOrder(): void {
  test.runIf(process.env["SCRIPTC_TEST_REQUIRE_LINK_ORDER"] === "1")("this job has a linker able to order, ld.lld included", () => {
    expect({ linkerOrders, lldPresent }).toEqual({ linkerOrders: true, lldPresent: true });
  });
}
