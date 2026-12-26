// An agent is a value a library may inspect: zapo takes one http.Agent for its proxy options and refuses what has no
// addRequest. `new http.Agent()`, `new https.Agent()` and `new http.Agent({})` had no members at all (wrong before: held
// as unknown, as any, in a field, through a spread, shared by two clients). An agent given options or subclassed was right.
import http from "node:http";
import https from "node:https";

function probe(v: unknown): string {
  if (typeof v !== "object" || v === null) return "not-object";
  const o = v as { readonly addRequest?: unknown; readonly createConnection?: unknown; readonly destroy?: unknown; readonly options?: unknown; readonly sockets?: unknown };
  return ["addRequest" in v, typeof o.addRequest, typeof o.createConnection, typeof o.destroy, typeof o.options, typeof o.sockets, v instanceof http.Agent, v instanceof https.Agent].join(",");
}

interface Options {
  readonly id: string;
  readonly proxy?: { readonly ws?: http.Agent; readonly mediaUpload?: http.Agent; readonly mediaDownload?: http.Agent };
}
function client(options: Options): void {
  const raw = options.proxy as unknown;
  const proxy = raw as { readonly ws?: unknown; readonly mediaUpload?: unknown; readonly mediaDownload?: unknown };
  console.log(options.id, probe(proxy.ws), probe(proxy.mediaUpload), probe(proxy.mediaDownload));
}
class Rpc {
  public agent: https.Agent | null = null;
}
function share(agent: http.Agent): void {
  for (const id of ["first", "second"]) client({ id, proxy: { ws: agent, mediaUpload: agent, mediaDownload: agent } });
}
class Own extends http.Agent {}

share(new http.Agent());
share(new https.Agent());
share(new http.Agent({}));
share(new https.Agent({ rejectUnauthorized: false }));
share(new Own());

const rpc = new Rpc();
rpc.agent = new https.Agent();
share(rpc.agent!);

const unknownOne: unknown = new http.Agent();
const anyOne: any = new https.Agent();
const base = { agent: new https.Agent() };
const spread = { ...base, id: "y" };
const options = {};
const fromVariable = new http.Agent(options);
console.log(probe(unknownOne));
console.log(probe(anyOne));
console.log(probe(spread.agent));
console.log(probe(fromVariable));
anyOne.destroy();
console.log(typeof anyOne.addRequest, Object.keys(anyOne.sockets).length, anyOne instanceof https.Agent);

// an agent that only serves requests stays the runtime's own
const server = http.createServer((q, r) => r.end("served " + String(q.url)));
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const only = new http.Agent();
  http.get({ host: "127.0.0.1", port, path: "/own", agent: only }, (res) => {
    let body = "";
    res.on("data", (d: Buffer) => {
      body += String(d);
    });
    res.on("end", () => {
      console.log(body);
      only.destroy();
      server.close();
    });
  });
});
