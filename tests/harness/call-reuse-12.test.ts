/* Part 12 of 12 of the call-reuse tests (call-reuse-suite.ts): do not delete one, corpus-parts.test.ts fails when the set here stops being
 * exactly 1..N. */
import { defineCallReuseSuite } from "./call-reuse-suite.js";

defineCallReuseSuite(12, 12);
