// proxy.ws as an http.Agent the application writes: every connection it opens goes to the proxy.
import { Agent } from "node:http";
import { connect } from "node:net";
import { connectOnce, counter, listen } from "./zapo-proxy-common.ts";

class ProxyAgent extends Agent {
  proxyPort = 0;
  createConnection(options: unknown, callback?: unknown): ReturnType<typeof connect> {
    return connect(this.proxyPort, "127.0.0.1");
  }
}

async function main(): Promise<void> {
  const target = counter();
  const proxy = counter();
  const port = await listen(target);
  const proxyPort = await listen(proxy);
  await connectOnce("plain", port, undefined);
  console.log("no proxy: target reached", target.connections > 0);
  const before = target.connections;
  const agent = new ProxyAgent();
  agent.proxyPort = proxyPort;
  await connectOnce("proxied", port, { ws: agent });
  console.log("agent: proxy reached", proxy.connections > 0, "direct connections", target.connections - before);
  process.exit(0);
}

main().catch((e) => {
  console.log("failed", (e as Error).message);
  process.exit(1);
});
