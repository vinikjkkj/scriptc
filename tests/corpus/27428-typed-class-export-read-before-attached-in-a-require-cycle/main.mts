// A require cycle between typed JavaScript modules: the declarations carry the cycle, the statements are in the JavaScript beside them.
import { A } from "./a.js";
import { probe } from "./b.js";
probe("end");
console.log(new A().who());
