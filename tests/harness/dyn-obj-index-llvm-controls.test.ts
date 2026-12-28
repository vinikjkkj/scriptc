/* One quarter of dyn-obj-index-suite.ts (llvm, controls): vitest runs one file in one worker, so the suite is four files. */
import { declare } from "./dyn-obj-index-suite.js";

declare(["llvm"], "controls");
