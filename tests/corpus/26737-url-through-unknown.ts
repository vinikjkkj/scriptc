// A URL held in an 'unknown' slot keeps its members, setters, searchParams, printing and JSON.
function show(x: unknown): void {
  console.log(x);
  console.log(JSON.stringify({ x }), String(x), `${x}`);
}
class Box { v: unknown; constructor(v: unknown) { this.v = v; } }
const u = new URL("http://a%40:b@h.test:81/p?q=1&r=two#f");
const b = new Box(u);
show(b.v);
const d = b.v as any;
console.log(d.href, d.protocol, d.username, d.password, d.host, d.hostname, d.port, d.pathname, d.search, d.hash, d.origin);
console.log(typeof d, d.nope, "href" in d, "nope" in d);
d.pathname = "/z"; d.port = 90; d.protocol = "https:";
console.log(u.href, d.toString());
const sp = d.searchParams;
sp.append("k", 1); sp.set("q", "9"); sp.delete("r"); sp.sort();
console.log(sp.get("q"), sp.get("zz"), sp.getAll("k"), sp.has("k"), sp.has("k", "2"), sp.size, sp.toString(), u.search);
sp.forEach((v: string, k: string) => console.log("each", k, v));
console.log(sp);
console.log(decodeURIComponent(d.username), [d], { n: { m: { o: d } } });
const back: URL = b.v as URL;
console.log(back.href);
const e = new Box(new URL("http://x.test/")).v as any;
try { e.href = "nope"; } catch (err) { console.log((err as Error).message); }
console.log(e);
