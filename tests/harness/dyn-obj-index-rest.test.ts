// One part of dyn-obj-index-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { declare } from "./dyn-obj-index-suite.js";

const ELSEWHERE = ["25850", "25856"];
declare(["c"], "rows", (row) => !ELSEWHERE.includes(row));
