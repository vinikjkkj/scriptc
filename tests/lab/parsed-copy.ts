interface Snapshot {
  userJid: string;
  updatedAtMs: number;
}
const raw: any = JSON.parse('{"userJid":"a","updatedAtMs":5,"extra":true}');
const parsed: Snapshot = raw;
parsed.updatedAtMs = 6;
console.log(raw.updatedAtMs, parsed.updatedAtMs);
raw.userJid = "b";
console.log(parsed.userJid);
console.log(JSON.stringify(parsed), Object.keys(parsed).join(","));
