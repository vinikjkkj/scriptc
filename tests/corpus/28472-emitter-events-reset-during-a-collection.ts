// `this._events = {}` drops every listener of the emitter at once.
import { EventEmitter } from "node:events";

process.env.SCR_CYCLE_THRESHOLD = "1";

class Hub extends EventEmitter {
  n = 0;
}

function add(h: Hub, tag: number): void {
  const box = { tag, hub: h };
  h.on("a", () => {
    box.hub.n += box.tag;
  });
}

// a key only known at run time: the literal spelling of this write is a compile error here
const key: string = process.argv.length > 99 ? "zz" : "_events";
function reset(d: any, name: string): void {
  d[name] = {};
}

let total = 0;
for (let r = 0; r < 300; r++) {
  const h = new Hub();
  for (let i = 0; i < 4; i++) add(h, i);
  h.emit("a");
  reset(h, key);
  total += h.n + h.listenerCount("a") + (h.emit("a") ? 1 : 0);
}
console.log(total);
