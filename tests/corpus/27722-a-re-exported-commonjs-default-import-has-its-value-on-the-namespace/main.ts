// The namespace of a module that re-exports default imports of CommonJS modules (ws's wrapper.mjs): each name holds
// what `require` of that module answers, not a stub.
async function main(): Promise<void> {
  const w: any = await import("./wrapper.mjs");
  console.log(Object.keys(w), typeof w.extension);
  console.log(w.extension.parse("a,b"), w.extension.format({ q: 1 }), w.nodeDefault.colors.length);
  try { w.extension.parse("!"); } catch (e) { console.log((e as Error).name, (e as Error).message); }
}
main();
