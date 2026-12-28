interface Snap {
  userJid: string;
  altUserJid?: string;
  updatedAtMs: number;
}
interface Rec extends Snap {
  expiresAtMs: number;
}
const records = new Map<string, Rec>();
function upsert(s: Snap): void {
  const a = s.altUserJid;
  const at = s.updatedAtMs + 100;
  if (a === undefined) records.set(s.userJid, { userJid: s.userJid, updatedAtMs: s.updatedAtMs, expiresAtMs: at });
  else records.set(s.userJid, { userJid: s.userJid, altUserJid: a, updatedAtMs: s.updatedAtMs, expiresAtMs: at });
}
function live(j: string): Snap | null {
  const r = records.get(j);
  if (!r) return null;
  return r;
}
upsert({ userJid: "a", updatedAtMs: 1 });
upsert({ userJid: "b", altUserJid: "lid", updatedAtMs: 2 });
for (const j of ["a", "b"]) {
  const n = live(j);
  if (!n) continue;
  console.log(JSON.stringify(Object.entries(n)), Object.values(n).length);
  const { userJid, ...rest } = n;
  console.log(userJid, rest.altUserJid, rest.updatedAtMs);
  console.log(userJid, JSON.stringify(rest));
}
