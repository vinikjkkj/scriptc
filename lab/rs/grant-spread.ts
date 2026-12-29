interface Session { regId: number; prev: number[] }
function bump(s: Session): Session {
  return { ...s, regId: s.regId + 1 };
}
const fromStore = { regId: 1, prev: [1], savedAt: "yesterday" };
const loaded = fromStore as unknown as Session;
console.log(JSON.stringify(bump(loaded)));
