/* library-int-suite.ts: the c emission. A second file because vitest runs one file in one worker. */
import { libraryInt } from "./library-int-suite.js";

libraryInt(["c"], false);
