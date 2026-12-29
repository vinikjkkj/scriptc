interface Session { regId: number; prev: number[] }
function bump(s: Session): Session {
  return { ...s, regId: s.regId + 1 };
}
const loaded = JSON.parse('{"regId":1,"prev":[1],"x":true}') as unknown as Session;
console.log(JSON.stringify(bump(loaded)));
