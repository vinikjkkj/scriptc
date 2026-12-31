// One part of dyn-class-meta-cache-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { declare } from "./dyn-class-meta-cache-suite.js";

declare(["c"], "controls", (row) => row === "26480:13");
