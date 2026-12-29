interface Session { regId: number; prev: number[] }
const fromStore = { regId: 1, prev: [1], savedAt: "a" };
const s = fromStore as unknown as Session;
s.regId = 5;
fromStore.savedAt = "b";
console.log(fromStore.regId, JSON.stringify(s), s === (fromStore as unknown as Session));
