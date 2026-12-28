import { isDeepStrictEqual } from "node:util";

interface Opt { a?: number }

const holds: Opt = { a: undefined };
const empty: Opt = {};
console.log(isDeepStrictEqual(holds, empty), isDeepStrictEqual(empty, {} as Opt));
