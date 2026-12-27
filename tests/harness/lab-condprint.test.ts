import { join } from "node:path";
import { test } from "vitest";
import { analyze } from "../../packages/compiler/src/index.js";

test("lab: the condition-dependent print fires", () => {
  for (const n of ["27761-a-conditional-spread-of-a-literal-keeps-its-place", "27764-a-key-repeated-around-a-conditional-spread", "27765-two-conditional-spreads-in-a-row"])
    analyze(join(__dirname, "../corpus", `${n}.ts`).split("\\").join("/"), {});
});
