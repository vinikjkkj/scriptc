const s: (string | number)[] = [1, "b", 3];
const f = s.findLast((x) => {
  s.splice(0);
  return false;
});
console.log(f);
