// Array destructuring past the length binds undefined, as Node does, instead of aborting the process.
interface Row { id: number; name: string }
class K { v = 1; get(): number { return this.v; } }
function send(s: string): void { console.log("send", s.length); }
function jid(j: string): void {
  const [user, server] = j.split("@");
  if (!server) { console.log("no server", user, server === undefined, typeof server); return; }
  send(user!); send(server);
}
function kv(line: string): void { const [k, v] = line.split("="); console.log(`${k}=${v}`, v ?? "none"); }
function rows(r: Row[]): void {
  const [first] = r;
  if (!first) { console.log("empty"); return; }
  console.log(first.id, first.name);
}
function member(r: Row[]): void { const [first] = r; try { console.log(first!.name); } catch (e) { console.log((e as Error).constructor.name, (e as Error).message); } }
function strmember(s: string): void { const [, b] = s.split("."); try { console.log(b!.length, b!.toUpperCase()); } catch (e) { console.log((e as Error).message); } }
function nums(a: number[]): void {
  const [p, q] = a;
  const y = q! + 1;
  console.log(p, q, y, q! * 2, [y], `${y}`, JSON.stringify({ y, q }), Math.max(q!, 1), Number.isNaN(y), String(y), q ?? 5, typeof q, q === undefined);
  take(q!);
}
function take(x: number): void { console.log(x, x + 1, x === undefined, [x, x + 1]); }
function bools(a: boolean[]): void { const [p, q] = a; console.log(p, q, !q); }
function inst(a: K[]): void { const [, k] = a; try { console.log(k!.get()); } catch (e) { console.log((e as Error).message); } }
function nested(x: string[][], o: Row[][]): void {
  try { const [[u], [w]] = x; console.log(u, w); } catch (e) { console.log((e as Error).message); }
  try { const [[{ id }]] = o; console.log(id); } catch (e) { console.log((e as Error).message); }
}
function inner(x: string[][]): void { const [[u, v]] = x; console.log(u, v); }
function loop(m: string[][]): void { for (const [a, b] of m) console.log(a, b); }
function param([a, b]: string[]): void { console.log(a, b); }
function three(s: string): void { const [a, b, ...rest] = s.split(","); console.log(a, b, rest.length); }
for (const j of ["u@s", "nouser", ""]) jid(j);
kv("a=1"); kv("a");
rows([]); rows([{ id: 1, name: "x" }]);
member([]); strmember("q"); strmember("q.r");
nums([1]); nums([1, 2]);
bools([true]);
inst([new K()]); inst([new K(), new K()]);
nested([["a"]], [[]]);
inner([["z"]]);
loop([["a"], ["b", "c"]]);
param(["p"]); three("x");
