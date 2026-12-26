// A type that ADDS members to Node's connect options is the program's record: a function taking it compiles.
import type { Both, Opts } from "./lib.ts";

async function main(): Promise<void> {
  const { createStore, showOpts, showBoth, Impl, Client } = await import("./lib.ts");
  console.log(createStore({ redis: { label: "a", host: "h", db: 2 }, prefix: "p" }).name);
  console.log(createStore({ redis: new Client("c") }).name);
  const o: Opts = { label: "rec", host: "x", port: 1, db: 3 };
  console.log(showOpts(o));
  const i = new Impl();
  console.log(showOpts({ label: i.label, host: i.host, port: i.port }));
  const b: Both = { label: "both", port: 2 };
  console.log(showBoth(b));
  const { label, db } = o;
  console.log(label, db);
}
void main();
