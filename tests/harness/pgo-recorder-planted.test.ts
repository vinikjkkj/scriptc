// One part of pgo-recorder-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./pgo-recorder-suite.js";

define("rest");
