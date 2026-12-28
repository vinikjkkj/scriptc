import assert from "node:assert/strict";

interface Opt { a?: number }

function verdict(run: () => void): string {
  try {
    run();
  } catch {
    return "differ";
  }
  return "equal";
}

const holds: Opt = { a: undefined };
const empty: Opt = {};
console.log("strict.deepEqual: " + verdict(() => assert.deepEqual(holds, empty)));
console.log("strict.notDeepEqual: " + verdict(() => assert.notDeepEqual(holds, empty)));
