// probe: key order of a conditional source spread whose empty arm is {}
const extra = { x: 1, y: "two" };
for (const on of [true, false]) {
  const read = { a: 0, ...(on ? extra : {}), z: 3 };
  console.log(JSON.stringify(read), Object.keys(read).join(","));
}
