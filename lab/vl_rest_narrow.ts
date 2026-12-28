const wide = { a: "k", b: 2, c: 3 };
const narrow: { a: string; b: number } = wide;
const { a, ...rest } = narrow;
console.log(a, JSON.stringify(rest), JSON.stringify(narrow));
