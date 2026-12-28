import assert from "node:assert";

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
const parsed: Opt[] = [{ a: undefined }];
const bare: Opt[] = [{}];
console.log("same-type undefined-key vs absent: " + verdict(() => assert.deepStrictEqual(holds, empty)));
console.log("in an array: " + verdict(() => assert.deepStrictEqual(parsed, bare)));
console.log("negated: " + verdict(() => assert.notDeepStrictEqual(holds, empty)));
console.log("keys: " + Object.keys(holds).length + " " + Object.keys(empty).length);
