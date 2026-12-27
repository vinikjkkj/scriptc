// probe: key order of a plain spread between explicit properties
const extra = { x: 1, y: "two" };
const read = { a: 0, ...extra, z: 3 };
function make(): { x: number; y: string } {
  return { x: 1, y: "two" };
}
const called = { a: 0, ...make(), z: 3 };
console.log(JSON.stringify(read), Object.keys(read).join(","));
console.log(JSON.stringify(called), Object.keys(called).join(","));
