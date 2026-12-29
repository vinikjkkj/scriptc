const d = JSON.parse('{"a":1,"b":2}');
delete d.b;
Object.defineProperty(d, "b", { enumerable: true, get() { throw new Error("boom b"); } });
try { console.log(d.b); } catch (e) { console.log((e as Error).message); }
interface W { a: number; b: number }
try { const w = d as W; console.log("cast", w.a); } catch (e) { console.log((e as Error).message); }
