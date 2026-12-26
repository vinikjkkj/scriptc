// The same package imported statically and through import(): one module, one exports value.
import Box from "jsentry";

const OPTIONAL = "jsentry";

async function main(): Promise<void> {
  const ns = (await import(OPTIONAL)) as { readonly default?: unknown };
  console.log("static=" + typeof Box + " dynamic=" + typeof ns.default);
  console.log("same=" + String(ns.default === (Box as unknown)));
}
void main();
