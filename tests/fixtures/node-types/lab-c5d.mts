import type { IncomingHttpHeaders } from "node:http";

const headers: IncomingHttpHeaders = {};
const key: string = "proxy-authenticate";
function show(): void {
  const v: string | string[] = headers["proxy-authenticate"] || "";
  const first = Array.isArray(v) ? v[0].split(/\s/)[0] : v.split(/\s/)[0];
  console.log(Array.isArray(v), first);
}
show();
headers[key] = "Basic realm";
show();
headers[key] = ["Digest a", "Basic b"];
show();
