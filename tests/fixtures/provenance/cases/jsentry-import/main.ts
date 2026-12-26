// import() of a mapped package that ships JavaScript and no declarations (the ws shape), which no static import names: its
// entry joins the module graph from the import() site alone. Two sites of the package see one namespace.
const OPTIONAL = "jsentry";

async function first(): Promise<unknown> {
  return await import(OPTIONAL);
}

async function second(): Promise<unknown> {
  return await import(OPTIONAL);
}

async function main(): Promise<void> {
  const a: unknown = await first();
  const b: unknown = await second();
  const ad = (a as { readonly default?: unknown }).default;
  const bd = (b as { readonly default?: unknown }).default;
  console.log("namespace=" + typeof a + " default=" + typeof ad + " absent=" + typeof (a as { readonly WebSocket?: unknown }).WebSocket);
  console.log("same.namespace=" + String(a === b) + " same.default=" + String(ad === bd));
}
void main();
