const row: { a: string; b: number } = JSON.parse('{"a":"k","b":2,"c":3}');
const { a, ...rest } = row;
console.log(a, JSON.stringify(rest), JSON.stringify(row));
