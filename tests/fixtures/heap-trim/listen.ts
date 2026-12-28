/* A server that goes quiet with no timer of its own: after the drop, a listening socket is all that is pending. The first connection
 * takes a heap and holds it, the second drops it. tests/harness/heap-trim.test.ts drives both and times the trim that returns it. */
import { createServer } from "node:net";

const BLOCKS = 4000;
const LEN = 8000;
const KEEP = 20;

const survivors: string[] = [];
const held: string[] = [];

const server = createServer((socket) => {
  socket.on("data", () => {
    if (held.length === 0) {
      for (let i = 0; i < BLOCKS; i++) {
        const s = "x".repeat(LEN) + ":" + String(i);
        held.push(s);
        if (i % KEEP === 0) survivors.push(s);
      }
      socket.end("held " + String(survivors.length) + "\n");
    } else {
      held.length = 0;
      socket.end("dropped\n");
    }
  });
});

server.listen(0, "127.0.0.1", () => {
  const at = server.address();
  console.log("port " + String(typeof at === "object" && at !== null ? at.port : 0));
});
