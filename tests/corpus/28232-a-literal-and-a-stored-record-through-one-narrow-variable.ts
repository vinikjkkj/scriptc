// A record born narrow and a stored wider one pass through the same narrow-typed code.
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

function show(s: Snap): void {
  console.log(Object.keys(s).join(), "expiresAtMs" in s, s.updatedAtMs, s.deviceJids.length);
  console.log(JSON.stringify(s));
  console.log(JSON.stringify({ ...s }));
  s.updatedAtMs += 1;
}
const born: Snap = { userJid: "z", deviceJids: ["q"], updatedAtMs: 40 };
const kept = live("a");
if (kept) {
  records.delete("a");
  upsert({ userJid: "a", deviceJids: [], updatedAtMs: 500 });
  for (const s of [born, kept]) show(s);
  console.log(born.updatedAtMs, kept.updatedAtMs, records.get("a")?.updatedAtMs, kept === live("a"));
}
async function later(): Promise<void> {
  const h = live("b");
  records.delete("b");
  await new Promise<void>((r) => setTimeout(r, 1));
  if (h) show(h);
}
void later();
