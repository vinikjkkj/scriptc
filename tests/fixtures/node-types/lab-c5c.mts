import type { IncomingHttpHeaders } from "node:http";

const headers: IncomingHttpHeaders = {};
const key: string = "proxy-authenticate";
headers[key] = "Basic";
const v = headers["proxy-authenticate"];
console.log(v === undefined ? "u" : Array.isArray(v) ? "arr" : "str " + v);
headers[key] = ["a", "b"];
const w = headers["proxy-authenticate"];
console.log(w === undefined ? "u" : Array.isArray(w) ? "arr" : "str " + w);
