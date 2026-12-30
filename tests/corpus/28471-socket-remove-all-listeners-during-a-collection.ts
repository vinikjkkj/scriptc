// The same over a socket's own listener lists, which only the list holds.
import * as net from "node:net";

process.env.SCR_CYCLE_THRESHOLD = "1";

// untyped receiver: the typed Socket declarations carry no removeAllListeners
function strip(s: any): void {
  s.removeAllListeners("timeout");
}

let total = 0;
for (let r = 0; r < 300; r++) {
  const s = new net.Socket();
  for (let i = 0; i < 4; i++) {
    const box = { tag: i, s };
    s.on("timeout", () => {
      total += box.tag + (box.s === s ? 1 : 0);
    });
  }
  strip(s);
  total += 1;
  s.destroy();
}
console.log(total);
