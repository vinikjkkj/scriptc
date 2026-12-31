// One part of provenance-twin-record-view-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./provenance-twin-record-view-suite.js";

define(1);
