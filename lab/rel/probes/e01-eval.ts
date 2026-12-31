const body = process.argv.length > 99 ? "return 1" : "return a * " + String(process.argv.length + 4);
const f = new Function("a", body);
console.log(f(6) > 0, eval("40 + 2"));
