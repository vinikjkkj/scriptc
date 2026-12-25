// proxy.ws as an undici-style dispatcher.
import { connectOnce, counter, listen } from "./zapo-proxy-common.ts";

async function main(): Promise<void> {
  const target = counter();
  const port = await listen(target);
  await connectOnce("plain", port, undefined);
  console.log("no proxy: target reached", target.connections > 0);
  const before = target.connections;
  let dispatched = 0;
  const dispatcher = {
    dispatch(...args: readonly unknown[]): unknown {
      dispatched++;
      throw new Error("via proxy");
    },
  };
  await connectOnce("proxied", port, { ws: dispatcher });
  console.log("dispatcher: used", dispatched > 0, "direct connections", target.connections - before);
  process.exit(0);
}

main().catch((e) => {
  console.log("failed", (e as Error).message);
  process.exit(1);
});
