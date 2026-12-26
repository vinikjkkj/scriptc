// A package's sources import a class only to name it in types, which closes a cycle on paper. Its published build has no
// such require, so the sources compile, and the modules evaluate in the build's order.
import { Address } from "typecycle";

console.log(new Address(32).text());
