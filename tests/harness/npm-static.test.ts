// One part of npm-static-suite.ts: vitest runs one file in one worker, and CI shards by file.
import { define } from "./npm-static-suite.js";

define("pilots");
