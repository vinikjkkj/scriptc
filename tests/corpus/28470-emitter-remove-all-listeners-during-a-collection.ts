// removeAllListeners drops the last holder of each listener, and a listener that captures its emitter makes that release a
// candidate for the cycle collector while the list is being emptied.
import { EventEmitter } from "node:events";

process.env.SCR_CYCLE_THRESHOLD = "1";

class Hub extends EventEmitter {
  n = 0;
}

function add(h: Hub, name: string, tag: number): void {
  const box = { tag, hub: h };
  h.on(name, () => {
    box.hub.n += box.tag;
  });
}

let total = 0;
for (let r = 0; r < 300; r++) {
  const h = new Hub();
  for (let i = 0; i < 4; i++) add(h, "a", i);
  add(h, "b", 10);
  h.emit("a");
  h.emit("b");
  h.removeAllListeners("a");
  add(h, "a", 100);
  h.emit("a");
  h.removeAllListeners();
  total += h.n + h.listenerCount("a") + h.listenerCount("b");
}
console.log(total);
