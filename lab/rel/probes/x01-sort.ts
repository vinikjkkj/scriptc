const a: string[] = [];
for (let i = 0; i < 20000; i++) a.push("s" + ((i * 7919) % 20000));
const t = Date.now();
a.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
console.error("sort ms", Date.now() - t);
console.log(a[0], a[19999]);
