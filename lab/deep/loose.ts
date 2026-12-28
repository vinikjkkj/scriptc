import assert from "node:assert";

interface Opt { a?: number }

const holds: Opt = { a: undefined };
const empty: Opt = {};
try {
  assert.deepEqual(holds, empty);
  console.log("loose equal");
} catch {
  console.log("loose differ");
}
