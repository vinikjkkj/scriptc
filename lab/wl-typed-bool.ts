const s = [true, false, true];
const seen: string[] = [];
const f = s.find((x, i) => {
  s.length = 1;
  seen.push(`${i}:${x}`);
  return false;
});
console.log(seen.join(), f);
const m = [true, false, true];
console.log(m.map((x) => {
  m.length = 1;
  return x;
}));
