interface Snap {
  userJid: string;
  altUserJid?: string;
  updatedAtMs: number;
}
interface Rec extends Snap {
  expiresAtMs: number;
}
const records = new Map<string, Rec>();
records.set("a", { userJid: "a", updatedAtMs: 1, expiresAtMs: 101 });
records.set("b", { userJid: "b", altUserJid: "lid", updatedAtMs: 2, expiresAtMs: 102 });
function live(j: string): Snap | null {
  const r = records.get(j);
  if (!r) return null;
  return r;
}
for (const j of ["b", "a"]) {
  const n = live(j);
  if (!n) continue;
  console.log(n.userJid, n.altUserJid);
  const { userJid, ...rest } = n;
  console.log(userJid, rest.altUserJid, rest.updatedAtMs);
}
