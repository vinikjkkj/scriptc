const names = ["a", "b"];
const body = "return {" + names.map((n, i) => `${n}: row[${i}]`).join(",") + "}";
const parse = new Function("row", body);
console.log(JSON.stringify(parse([1, process.argv.length])));
