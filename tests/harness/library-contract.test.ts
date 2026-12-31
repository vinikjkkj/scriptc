// One part of library-contract-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./library-contract-suite.js";

define(["llvm"], false);
