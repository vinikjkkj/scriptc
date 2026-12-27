interface Wide { readonly a: string; readonly b: string; readonly extra: string }
interface Narrow { readonly a: string; readonly b: string }
const wide: Wide = { a: "A", b: "B", extra: "X" };
const narrow: Narrow = wide;
console.log(Object.keys(narrow).join("|"));
