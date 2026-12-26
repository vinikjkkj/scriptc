// events.once: the argument array, the rejection on 'error', options.signal (an AbortError, also when it already aborted),
// no listener left behind, and the turn the promise settles on. Sockets, emitters and subclasses of EventEmitter.
import { EventEmitter, once } from "node:events";
import events from "events";
import net from "node:net";

class Sub extends EventEmitter {
  tag = 1;
}

const server = net.createServer((s) => s.on("error", () => {}));
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const run = async (): Promise<void> => {
    const socket = net.connect({ host: "127.0.0.1", port });
    await once(socket, "connect");
    console.log("connected", socket.destroyed);
    socket.destroy();
    const bad = net.connect({ host: "127.0.0.1", port: 1 });
    try {
      await once(bad, "connect");
    } catch (error) {
      console.log("failed", (error as NodeJS.ErrnoException).code);
    }
    const emitter = new EventEmitter();
    setTimeout(() => emitter.emit("go", 1, "two"), 1);
    const got = await events.once(emitter, "go");
    console.log("emitter", got.length, got[0], got[1], emitter.listenerCount("error"), emitter.listenerCount("go"));
    const sub = new Sub();
    setTimeout(() => sub.emit("go", 3), 1);
    const [value] = await once(sub, "go");
    console.log("sub", value);
    setTimeout(() => emitter.emit("error", new Error("boom")), 1);
    try {
      await once(emitter, "go");
    } catch (error) {
      console.log("rejected", (error as Error).message, emitter.listenerCount("go"));
    }
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 1);
    try {
      await once(emitter, "go", { signal: controller.signal });
    } catch (error) {
      const e = error as NodeJS.ErrnoException;
      console.log(e.name, e.code, e.message, emitter.listenerCount("go"), emitter.listenerCount("error"));
    }
    try {
      await once(emitter, "go", { signal: controller.signal });
    } catch (error) {
      console.log("already", (error as Error).name);
    }
    const order: string[] = [];
    const ticks = async (): Promise<void> => {
      for (let i = 0; i < 6; i++) {
        await null;
        order.push("t" + i);
      }
    };
    const waiting = once(emitter, "go").then(() => order.push("once"));
    emitter.emit("go");
    await Promise.all([waiting, ticks()]);
    console.log(order.join(" "));
    server.close();
    process.exit(0);
  };
  void run();
});
