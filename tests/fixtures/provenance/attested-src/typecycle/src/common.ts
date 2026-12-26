// Address is only named in types here, so the build has no require of ./address and Node sees no cycle.
import { Address } from "./address";

console.log("common evaluated");

export function describe(a: Address): string {
  return "address/" + a.bits;
}

export function width(a: Address): number {
  return a.bits / 8;
}
