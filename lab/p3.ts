const d = { a: 1, get b(): number { throw new Error("boom b"); } };
const u: unknown = d;
interface W { a: number; b: number }
try { const w = u as W; console.log("cast", w.a); } catch (e) { console.log((e as Error).message); }
