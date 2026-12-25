// proxy.ws as the http.Agent of the http-proxy-agent package.
import { HttpProxyAgent } from "http-proxy-agent";
import { connectOnce, counter, listen } from "./zapo-proxy-common.ts";


async function main(): Promise<void> {
  const target = counter();
  const proxy = counter();
  const port = await listen(target);
  const proxyPort = await listen(proxy);
  await connectOnce("plain", port, undefined);
  console.log("no proxy: target reached", target.connections > 0);
  const before = target.connections;
  const agent = new HttpProxyAgent("http://127.0.0.1:" + proxyPort);
  await connectOnce("proxied", port, { ws: agent });
  console.log("agent: proxy reached", proxy.connections > 0, "direct connections", target.connections - before);
  process.exit(0);
}

main().catch((e) => {
  console.log("failed", (e as Error).message);
  process.exit(1);
});
