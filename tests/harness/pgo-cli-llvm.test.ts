// One part of pgo-cli-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./pgo-cli-suite.js";

define(["llvm"], true);
