// LAB: phase times of one build, through the compiler's own production-inert tap.
import { appendFileSync } from "node:fs";
const out = process.env.LAB_PHASES;
if (out) globalThis.__scrPhaseTap = (n, ms) => appendFileSync(out, `${n} ${ms.toFixed(0)}\n`);
