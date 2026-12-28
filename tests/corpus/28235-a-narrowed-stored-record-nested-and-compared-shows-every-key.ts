// Surfaces reached through a container or a comparison: each sees the whole stored object, not the narrow declaration.
import { deepStrictEqual } from "node:assert";
import { isDeepStrictEqual, inspect } from "node:util";

interface Snap {
  userJid: string;
  updatedAtMs: number;
}
interface Rec extends Snap {
  expiresAtMs: number;
}
const records = new Map<string, Rec>();
records.set("a", { userJid: "a", updatedAtMs: 1, expiresAtMs: 101 });
records.set("b", { userJid: "a", updatedAtMs: 1, expiresAtMs: 102 });
function live(jid: string): Snap | null {
  const r = records.get(jid);
  if (!r) return null;
  return r;
}
const n = live("a");
const o = live("b");
if (n && o) {
  console.log(n);
  console.log([n], { inner: n });
  console.log(inspect(n), `${JSON.stringify([n])}`);
  console.log(JSON.stringify({ inner: n }, null, 2));
  console.log(isDeepStrictEqual(n, o), isDeepStrictEqual(n, { userJid: "a", updatedAtMs: 1 }));
  try {
    deepStrictEqual(n, o);
    console.log("equal");
  } catch {
    console.log("differs");
  }
  console.log(JSON.stringify(Object.assign({ z: 0 }, n)));
  console.log(JSON.stringify(structuredClone(n)), JSON.stringify(Object.values(n)));
}
