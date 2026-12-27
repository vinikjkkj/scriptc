interface Snapshot {
  userJid: string;
  n: number;
}
interface Stored extends Snapshot {
  exp: number;
}
const raw: any = JSON.parse('{"userJid":"a","n":1}');
const parsed: Snapshot = raw;
const records = new Map<string, Stored>();
records.set("a", { ...parsed, exp: 2 });
function live(): Snapshot | null {
  const record = records.get("a");
  return record ? record : null;
}
const narrow = live()!;
narrow.n = 5;
console.log(records.get("a")!.n, Object.keys(narrow).join(","), narrow === live());
