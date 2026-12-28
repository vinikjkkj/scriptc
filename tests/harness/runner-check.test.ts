import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const script = join(import.meta.dirname, "runner-check.mjs");
const step = { name: "Set up job", conclusion: "success" };
const ask = (jobs: object[]): string => execFileSync(process.execPath, [script, "oracle"], { input: JSON.stringify({ jobs }), encoding: "utf8" }).trim();

describe("runner-check", () => {
  test("a job no runner took never ran", () => {
    expect(ask([{ name: "oracle", conclusion: "cancelled", runner_name: "", steps: [] }])).toBe("never_ran=true");
  });

  test.for([
    ["failed", { name: "oracle", conclusion: "failure", runner_name: "GitHub Actions 7", steps: [step] }],
    ["ran past its limit", { name: "oracle", conclusion: "cancelled", runner_name: "GitHub Actions 7", steps: [step] }],
    ["got a runner and no step", { name: "oracle", conclusion: "cancelled", runner_name: "GitHub Actions 7", steps: [] }],
    ["is not in the list", { name: "another", conclusion: "cancelled", runner_name: "", steps: [] }],
  ] as const)("a job that %s is not asked again", ([, job]) => {
    expect(ask([job])).toBe("never_ran=false");
  });
});
