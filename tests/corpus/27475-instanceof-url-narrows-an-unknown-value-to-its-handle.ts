// An 'unknown' value that 'instanceof URL' or 'instanceof URLSearchParams' accepted is that handle: every member
// works on it, the text conversions included, and it can be handed to a parameter, http.request and fetch.
import * as http from "node:http";
interface AgentLike { readonly proxy?: unknown }
function hostOf(u: URL): string { return u.host; }
function count(p: URLSearchParams): number { return p.getAll("a").length; }
function read(agent: AgentLike): string {
  const value = agent.proxy;
  if (value instanceof URL) {
    value.searchParams.append("a", "3");
    const same: URL = value;
    return [value.href, value.protocol, value.host, value.hostname, value.port, value.pathname, value.search, value.hash,
      value.origin, value.username, value.password, value.toString(), value.toJSON(), String(value), `${value}`,
      value.searchParams.get("a"), hostOf(value), hostOf(same), count(value.searchParams)].join("|");
  }
  if (value instanceof URLSearchParams) {
    value.append("z", "1");
    let out = "";
    for (const [k, v] of value) out += k + "=" + v + ";";
    return [out, value.toString(), value.get("z"), value.has("a"), value.size, count(value)].join("|");
  }
  return "other";
}
function direct(agent: AgentLike): string {
  if (agent.proxy instanceof URL) return agent.proxy.href + " " + agent.proxy.searchParams.toString();
  return "no";
}
const url = new URL("http://u:p@proxy.test:8080/x?a=1&a=2#h");
const params = new URLSearchParams("a=1&b=2");
console.log(read({ proxy: url }));
console.log(url.href);
console.log(direct({ proxy: url }), direct({ proxy: "s" }));
console.log(read({ proxy: params }));
console.log(params.toString());
console.log(read({ proxy: "http://x/" }), read({}), read({ proxy: { href: "x" } }));
const server = http.createServer((req, res) => { res.end(req.url); });
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const holder: { target: unknown } = { target: new URL("http://127.0.0.1:" + port + "/via-unknown?q=1") };
  const t = holder.target;
  if (t instanceof URL) {
    http.request(t, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        console.log("request", res.statusCode, body);
        fetch(t).then((r) => r.text()).then((text) => { console.log("fetch", text); server.close(); });
      });
    }).end();
  }
});
