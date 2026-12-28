const s = new Set(["a"]);
function has(x, k) { return x.has(k); }
try { s.has = (k) => "own " + k; console.log("own", String(has(s, "a"))); } catch (e) { console.log("threw", e.constructor.name, e.message); }
