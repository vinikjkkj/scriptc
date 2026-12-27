// A stored record whose shape is also a checked cast's (so it MAY be a view) but is a plain record at run time, returned
// narrower: the same object, before and after the record itself crosses into untyped code.
interface Snapshot { userJid: string; n: number; tags: string[] }
interface Stored extends Snapshot { exp: number }

const raw: any = JSON.parse('{"userJid":"c","n":7,"tags":["x"],"exp":9}');
const cast: Stored = raw;

const records = new Map<string, Stored>();
function put(userJid: string, n: number): void {
  records.set(userJid, { userJid, n, tags: ["a"], exp: n + 100 });
}
function live(userJid: string): Snapshot | null {
  const record = records.get(userJid);
  if (!record) return null;
  return record;
}
function poke(o: any, n: number): void {
  o.n = n;
}

put("a", 1);
put("b", 2);
const stored = records.get("a")!;
const narrow = live("a")!;
console.log(narrow === live("a"), narrow.n, Object.keys(narrow).join(","), JSON.stringify(narrow));
narrow.n = 5;
console.log(stored.n, stored.exp);
stored.n = 6;
console.log(narrow.n, narrow.tags.join(","));

// the stored record crosses into untyped code and is written there
const untyped: any = stored;
poke(untyped, 11);
console.log(stored.n, narrow.n, live("a")!.n, narrow === live("a"));
narrow.n = 12;
console.log(stored.n, untyped.n);
stored.userJid = "z";
console.log(narrow.userJid, untyped.userJid, JSON.stringify(narrow));

// the narrow view itself crosses
const other = live("b")!;
poke(other, 20);
console.log(records.get("b")!.n, other.n, other === live("b"));

// a record that already is a view stays one object too
records.set("c", cast);
const seen = live("c")!;
seen.n = 30;
console.log(cast.n, raw.n, live("c")!.n, live("missing"));
