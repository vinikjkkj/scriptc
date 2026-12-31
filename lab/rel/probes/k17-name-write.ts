const pe = new Error("x");
const a: any = pe;
a.name = "Q";
console.log(pe.name, a.name);
