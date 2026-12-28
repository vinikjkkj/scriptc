// Every listing of a stored record seen through its narrower type names the stored keys in their own order, optional absent or present.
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

function list(j: string): void {
  const n = live(j);
  const w = records.get(j);
  if (!n || !w) return;
  console.log(Object.keys(n).join());
  console.log(Object.keys(w).join());
  console.log(JSON.stringify(n));
  console.log(JSON.stringify(w));
  console.log(n);
  console.log(w);
  console.log("expiresAtMs" in n, "altUserJid" in n, "expiresAtMs" in w, "altUserJid" in w);
  console.log(JSON.stringify({ ...n }));
  console.log(JSON.stringify(Object.entries(n)));
  console.log(Object.values(n).length, Object.values(w).length);
  for (const k in n) console.log("for", k);
  const { userJid, ...rest } = n;
  console.log(userJid, JSON.stringify(rest));
  console.log(JSON.stringify(structuredClone(n)));
  console.log(JSON.stringify([n, { inner: n }]));
}
list("a");
list("b");
const k: string = "expiresAtMs";
const x = live("a");
if (x) console.log((x as unknown as Record<string, unknown>)[k]);
