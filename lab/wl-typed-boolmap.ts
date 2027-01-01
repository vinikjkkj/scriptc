const m = [true, false, true];
console.log(m.map((x) => {
  m.pop();
  return x;
}));
