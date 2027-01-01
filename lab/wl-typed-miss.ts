const s = ["a", "b", "c"];
const seen: string[] = [];
const f = s.find((x, i) => {
  s.length = 1;
  seen.push(`${i}:${x}`);
  return false;
});
console.log(seen.join(), f);
