// A generic export called through an untyped namespace value runs its body over arrays of its own type parameters.
import { createRing } from "./lib.ts";

type Ring = { set(k: string, v: number): void; get(k: string): number | undefined; slots(): number };

async function main(): Promise<void> {
  const typed = createRing<string, number>({ max: 2 });
  typed.set("t", 9);
  const box: unknown = await import("./lib.ts");
  const make = (box as Record<string, unknown>)["createRing"] as (o: { max: number }) => Ring;
  const ring = make({ max: 2 });
  ring.set("a", 1);
  ring.set("b", 2);
  ring.set("c", 3);
  console.log(typed.get("t"), ring.get("a"), ring.get("c"), ring.slots());
}
void main();
