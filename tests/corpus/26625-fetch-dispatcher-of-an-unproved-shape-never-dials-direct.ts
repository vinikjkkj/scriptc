// A fetch dispatcher whose static type proves nothing is still honoured: `undefined` dials direct, every other value
// answers as undici does, and none of them reaches the server behind the dispatcher's back.
import { createServer } from "node:http";

interface Handler {
  onConnect(abort: unknown): unknown;
  onHeaders(status: number, headers: readonly unknown[], resume: unknown, statusText: unknown): unknown;
  onData(chunk: unknown): unknown;
  onComplete(trailers: unknown): unknown;
  onError(err: unknown): unknown;
}
interface Proxy1 {
  dispatch(...args: readonly unknown[]): unknown;
}

let connections = 0;
let calls = 0;
const answering: Proxy1 = {
  dispatch: (...args: readonly unknown[]): unknown => {
    calls++;
    const opts = args[0] as { method: string; path: string };
    const h = args[1] as unknown as Handler;
    h.onConnect((): void => {});
    h.onHeaders(201, ["content-type", "text/plain"], null, "Created");
    h.onData(Buffer.from("proxied " + opts.method + " " + opts.path));
    h.onComplete([]);
    return true;
  },
};
const throwing: Proxy1 = {
  dispatch: (): unknown => {
    calls++;
    throw new Error("proxy down");
  },
};
const erroring: Proxy1 = {
  dispatch: (...args: readonly unknown[]): unknown => {
    calls++;
    (args[1] as unknown as Handler).onError(new Error("proxy refused"));
    return true;
  },
};

function describe(e: unknown): string {
  const err = e as Error & { code?: string; cause?: unknown };
  const cause = err.cause instanceof Error ? ` <- ${err.cause.name}: ${err.cause.message}` : "";
  return `${err.name}: ${JSON.stringify(err.message)} ${String(err.code)}${cause}`;
}

async function show(label: string, run: () => Promise<Response>): Promise<void> {
  try {
    const r = await run();
    console.log(label, r.status, r.statusText, await r.text(), "calls", calls, "connections", connections);
  } catch (e) {
    console.log(label, describe(e), "calls", calls, "connections", connections);
  }
}

// The graph-client spelling: the dispatcher travels as `unknown` into an asserted init.
function viaLiteral(url: string, dispatcher: unknown): Promise<Response> {
  const init = { method: "GET", dispatcher } as RequestInit;
  return fetch(url, init);
}
function viaCallLiteral(url: string, dispatcher: unknown): Promise<Response> {
  return fetch(url, { dispatcher } as RequestInit);
}
function viaWrite(url: string, dispatcher: unknown): Promise<Response> {
  const init: RequestInit = { method: "GET" };
  (init as { dispatcher?: unknown }).dispatcher = dispatcher;
  return fetch(url, init);
}
function viaFetchValue(url: string, dispatcher: unknown, impl: typeof fetch | undefined): Promise<Response> {
  const init = { dispatcher } as RequestInit;
  return (impl ?? fetch)(url, init);
}

const server = createServer((req, res) => {
  res.end("direct " + String(req.url));
});
server.on("connection", () => {
  connections++;
});
server.listen(0, async () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const url = `http://127.0.0.1:${port}/a?b=1`;
  const refused: [string, unknown][] = [
    ["null", null],
    ["zero", 0],
    ["false", false],
    ["empty", ""],
    ["nan", NaN],
    ["one", 1],
    ["true", true],
    ["text", "x"],
    ["object", {}],
    ["number-dispatch", { dispatch: 5 }],
    ["array", []],
    ["throwing", throwing],
    ["erroring", erroring],
    ["answering", answering],
  ];
  for (const [label, value] of refused) {
    await show("literal " + label, () => viaLiteral(url, value));
    await show("write " + label, () => viaWrite(url, value));
  }
  await show("call answering", () => viaCallLiteral(url, answering));
  await show("value answering", () => viaFetchValue(url, answering, undefined));
  await show("value throwing", () => viaFetchValue(url, throwing, fetch));
  const nullable: Proxy1 | null = connections > 100 ? answering : null;
  await show("union null", () => fetch(url, { dispatcher: nullable } as RequestInit));
  const optional: Proxy1 | undefined = connections > 100 ? undefined : answering;
  await show("union present", () => fetch(url, { dispatcher: optional } as RequestInit));
  console.log("before direct", connections);
  await show("literal undefined", () => viaLiteral(url, undefined));
  await show("write undefined", () => viaWrite(url, undefined));
  console.log("end", calls, connections > 0);
  server.close();
});
