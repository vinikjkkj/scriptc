// One part of dyn-asserted-mutation-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./dyn-asserted-mutation-suite.js";

define(["llvm"], true);
