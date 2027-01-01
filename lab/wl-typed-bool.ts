const s = [true, false, true];
const seen: string[] = [];
const f = s.find((x, i) => {
  s.splice(1);
  seen.push(`${i}:${x}`);
  return false;
});
console.log(seen.join(), f);
