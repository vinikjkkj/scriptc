// The complete zapo-js client, configured with a WebSocket proxy the way an application configures it (the public `proxy.ws` option), run beside Node. A
// local server stands where WhatsApp's would and counts the connections that reach it: a proxied client must add none. The first phase has no proxy and
// must add at least one, which proves the counter counts.
import { createServer, type Server } from "node:net";
import { WaClient, createNoopLogger, createStore } from "zapo-js";
import type { WaClientOptions } from "zapo-js";

export interface Counter {
  readonly server: Server;
  connections: number;
}

export function counter(): Counter {
  const state = { connections: 0 };
  const server = createServer((socket) => {
    state.connections++;
    socket.on("error", () => {});
    socket.destroy();
  });
  const result: Counter = {
    server,
    get connections(): number {
      return state.connections;
    },
    set connections(value: number) {
      state.connections = value;
    },
  };
  return result;
}

export function listen(target: Counter): Promise<number> {
  return new Promise((resolve) => {
    target.server.listen(0, "127.0.0.1", () => {
      const address = target.server.address();
      resolve(typeof address === "object" && address !== null ? address.port : 0);
    });
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function connectOnce(id: string, port: number, proxy: WaClientOptions["proxy"]): Promise<void> {
  const client = new WaClient(
    {
      store: createStore(),
      sessionId: id,
      connectTimeoutMs: 2000,
      chatSocketUrls: ["ws://127.0.0.1:" + port + "/ws/chat"],
      proxy,
    },
    createNoopLogger(),
  );
  client.connect().then(
    () => console.log(id, "connected"),
    () => {},
  );
  await wait(3000);
  await client.disconnect().catch(() => {});
}
