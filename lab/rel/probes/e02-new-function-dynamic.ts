const body = process.argv.length > 99 ? "return 1" : "return a * " + String(process.argv.length + 4);
console.log(new Function("a", body)(6) > 0);
