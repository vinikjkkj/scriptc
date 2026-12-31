// One part of layout-link-order-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./layout-link-order-suite.js";

define(["llvm"]);
