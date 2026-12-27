import { IncomingHttpHeaders } from "node:http";

function scheme(headers: IncomingHttpHeaders): string {
  const a = headers["proxy-authenticate"] || "";
  return Array.isArray(a) ? "list:" + a.join("|") : "one:" + a;
}
const h: IncomingHttpHeaders = {};
console.log(scheme(h));
h["proxy-authenticate"] = "";
console.log(scheme(h));
h["proxy-authenticate"] = "Basic realm";
console.log(scheme(h));
const two: IncomingHttpHeaders = {};
two["set-cookie"] = ["a", "b"];
const c = two["set-cookie"] || "none";
console.log(Array.isArray(c) ? c.length : c);
const e = two["x-none"] || "";
console.log(Array.isArray(e) ? "list" : "one:" + e);
