interface A { a: number }
interface T { x: A; y: A; z: A }
function mk(): any { return JSON.parse('{"x":{"a":1},"y":{"a":2},"z":{"a":"s"}}'); }
function check(d: unknown): string { try { const w = d as T; return "ok " + w.x.a; } catch (e) { return (e as Error).message; } }
const d1 = mk();
Object.defineProperty(d1, "y", { enumerable: true, get() { throw new Error("getter over data"); } });
console.log(check(d1));
const d2 = mk(); delete d2.y;
Object.defineProperty(d2, "y", { enumerable: true, get() { throw new Error("getter after delete"); } });
console.log(check(d2));
try { console.log(d2.y); } catch (e) { console.log((e as Error).message); }
