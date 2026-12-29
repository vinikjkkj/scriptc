const o: Record<string, number> = { "__@x": 1, b: 2 };
console.log(Object.keys(o).join(","), JSON.stringify(o));
const d = JSON.parse('{"__@ord@b":1,"b":2}');
console.log(Object.keys(d).join(","));
interface T { b: number }
const t = { "__@y": 3, b: 2 } as unknown as T;
console.log(Object.keys(t).join(","), JSON.stringify(t));
