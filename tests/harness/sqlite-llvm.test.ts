// One part of sqlite-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./sqlite-suite.js";

define(["llvm"], true);
