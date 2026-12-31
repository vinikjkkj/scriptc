/* Part 10 of 12 of the byte-copy tests (byte-copy-suite.ts): do not delete one, corpus-parts.test.ts fails when the set here stops being
 * exactly 1..N. */
import { defineByteCopySuite } from "./byte-copy-suite.js";

defineByteCopySuite(10, 12);
