interface T { x: number; y: number; z: number }
function mk(): any { return JSON.parse('{"x":1,"y":2,"z":"s"}'); }
function check(d: unknown): string { try { const w = d as T; return "ok " + w.x; } catch (e) { return (e as Error).message; } }
const d2 = mk(); delete d2.y;
Object.defineProperty(d2, "y", { enumerable: true, get() { throw new Error("getter after delete"); } });
console.log(check(d2));
