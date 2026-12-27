// What Node prints for row 27720 as main has it, on time and with the loop stalled past the 40 ms and 60 ms timers.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const source = readFileSync(new URL("../corpus/27720-stream-hooks-called-by-name.cjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const run = (code: string): string => spawnSync(process.execPath, ["-e", code], { encoding: "utf8" }).stdout;
const first = (out: string): string => (out.indexOf("later finish") < out.indexOf("option finish") ? "later" : "option");

test("Node keeps the case order on time and swaps it when the loop stalls", () => {
  const stall = "setTimeout(() => { const end = Date.now() + 200; while (Date.now() < end) {} }, 30);\n";
  const stalled = source.replace("retrying();\n", `retrying();\n${stall}`);
  expect(stalled).not.toBe(source);
  const a = run(source);
  const b = run(stalled);
  console.log(`--- on time\n${a}--- stalled\n${b}`);
  expect([first(a), first(b)]).toEqual(["later", "option"]);
});
