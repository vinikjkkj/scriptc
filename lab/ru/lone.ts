interface Snapshot { userJid: string; n: number }
interface Stored extends Snapshot { exp: number }
const records = new Map<string, Stored>();
records.set("a", { userJid: "a", n: 1, exp: 2 });
function live(): Snapshot {
  return records.get("a")!;
}
const narrow = live();
narrow.n = 5;
console.log(records.get("a")!.n, Object.keys(narrow).join(","), narrow === live());
