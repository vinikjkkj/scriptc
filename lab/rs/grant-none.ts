interface Session { regId: number; prev: number[] }
function bump(s: Session): Session {
  return { ...s, regId: s.regId + 1 };
}
const fromStore = { regId: 1, prev: [1] };
console.log(JSON.stringify(bump(fromStore)));
