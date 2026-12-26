// A package (reqval) takes the module.exports object of a second package it requires (reqleaf) as a VALUE, the ways
// the proxy packages take debug: under tsc's __importDefault, bare, called, a member read, from a function body. Every
// require answers the one object, and the leaf is evaluated once, where its first require stands.
import { go } from "reqval";

console.log(go());
