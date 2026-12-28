// The narrowed value is the stored object: identity, writes and deletes seen from both names, through arrays, maps, unions and unknown.
interface Snap {
  userJid: string;
  altUserJid?: string;
  deviceJids: readonly string[];
  updatedAtMs: number;
}
interface Rec extends Snap {
  expiresAtMs: number;
}
const records = new Map<string, Rec>();
function upsert(s: Snap): void {
  const a = s.altUserJid;
  const at = s.updatedAtMs + 100;
  if (a === undefined) records.set(s.userJid, { userJid: s.userJid, deviceJids: s.deviceJids, updatedAtMs: s.updatedAtMs, expiresAtMs: at });
  else records.set(s.userJid, { userJid: s.userJid, altUserJid: a, deviceJids: s.deviceJids, updatedAtMs: s.updatedAtMs, expiresAtMs: at });
}
function live(jid: string): Snap | null {
  const r = records.get(jid);
  if (!r) return null;
  return r;
}
upsert({ userJid: "a", deviceJids: ["d1", "d2"], updatedAtMs: 1 });
upsert({ userJid: "b", altUserJid: "lid", deviceJids: [], updatedAtMs: 2 });

const n = live("b");
const m = live("b");
const w = records.get("b");
if (n && m && w) {
  const ws: Snap = w;
  console.log(n === m, n === ws, n !== ws);
  w.updatedAtMs = 9;
  console.log(n.updatedAtMs, n.altUserJid);
  n.updatedAtMs = 11;
  console.log(w.updatedAtMs, w.expiresAtMs);
  delete n.altUserJid;
  console.log(w.altUserJid, "altUserJid" in w, Object.keys(w).join());
  n.altUserJid = "back";
  console.log(w.altUserJid, Object.keys(w).join(), Object.keys(n).join());
  const list: Snap[] = [n];
  const held = new Map<string, Snap>([["k", n]]);
  console.log(list[0] === ws, held.get("k") === ws, list.indexOf(ws), list.includes(m));
  const u: unknown = n;
  (u as { updatedAtMs: number }).updatedAtMs = 21;
  console.log(w.updatedAtMs, n.updatedAtMs, (u as Snap) === ws, JSON.stringify(u));
  w.expiresAtMs = 7;
  console.log(JSON.stringify(n), n === (u as Snap), n === ws);
}
