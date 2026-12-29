interface Session { regId: number; prev: number[] }
const fromStore = { savedAt: "a", regId: 1, mid: true, prev: [1], tail: undefined };
const s = fromStore as unknown as Session;
console.log(Object.keys(s).join(","));
console.log(JSON.stringify(s));
for (const k in s) console.log("in", k);
console.log(s);
