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
for (const j of ["b", "a"]) {
  const w = records.get(j);
  if (!w) continue;
  const n: Snap = w;
  console.log(n.userJid, n.altUserJid);
  const { userJid, ...rest } = n;
  console.log(userJid, rest.altUserJid, rest.updatedAtMs);
}
