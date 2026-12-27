interface Snapshot { userJid: string; n: number }
interface Stored extends Snapshot { exp: number }
const raw: any = JSON.parse('{"userJid":"c","n":7,"exp":9}');
const cast: Stored = raw;
console.log(cast.n);
function make(): Stored {
  return { userJid: "a", n: 1, exp: 101 };
}
const store = new Map<string, Stored>();
store.set("k", make());
console.log(Object.keys(store.get("k")!).join(","), JSON.stringify(store.get("k")));
