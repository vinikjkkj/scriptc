const s = [{ n: 1 }, { n: 2 }, { n: 3 }];
const f = s.findIndex((x) => {
  s.splice(1);
  return x === undefined;
});
console.log(f);
