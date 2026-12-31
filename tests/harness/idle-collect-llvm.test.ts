// One part of idle-collect-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./idle-collect-suite.js";

define(["llvm"], ["once", "geometric"]);
