// One part of idle-keep-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./idle-keep-suite.js";

define(["llvm"]);
