// A `this: T` function another module holds in an object: nothing binds the receiver at that call.
import { Box, twice } from "./box.ts";
const holder = { n: 1, twice };
console.log(holder.twice(), new Box().n);
