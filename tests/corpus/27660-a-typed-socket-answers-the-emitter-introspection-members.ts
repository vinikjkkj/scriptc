// A statically typed socket answers the EventEmitter limit and introspection members as Node does.
import net from "node:net";
const s = new net.Socket();
console.log(s.getMaxListeners(), s.listenerCount("end"), s.listenerCount("error"));
s.on("error", () => {});
s.on("data", () => {});
console.log(s.listenerCount("error"), s.listenerCount("data"), s.eventNames().join());
s.setMaxListeners(3).on("close", () => {});
console.log(s.getMaxListeners(), s.listeners("zzz").length, s.listenerCount("close"));
s.destroy();
