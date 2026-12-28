/* library-mode-suite.ts: the c emission. A second file because vitest runs one file in one worker. */
import { libraryMode } from "./library-mode-suite.js";

libraryMode(["c"], false);
