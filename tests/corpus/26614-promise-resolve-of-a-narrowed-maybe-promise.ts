// `Promise.resolve(v)` over a `boolean | Promise<boolean>` narrowed out of an optional call: a value wraps, a promise passes through, in Node's order.
interface R {
  owed?: () => boolean | Promise<boolean>;
}
async function upload(r: R): Promise<string> {
  const owed = r.owed?.();
  if (!owed) return "upload";
  return Promise.resolve(owed).then((is) => (is ? "skipped" : "upload"));
}
async function main(): Promise<void> {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < 12; i++) p = p.then(() => console.log("tick", i));
  console.log(await upload({}), await upload({ owed: () => true }), await upload({ owed: async () => false }), await upload({ owed: async () => true }));
}
main();
