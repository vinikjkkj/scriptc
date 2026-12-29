// A connected program that only receives (tests/harness/idle-keep.test.ts feeds it). With "timer" as the second argument it also runs a
// periodic timer of its own until the peer closes.
import { connect } from "node:net";

const port = Number(process.argv[2]);
let bytes = 0;
let ticks = 0;
const timer = process.argv.length > 3 && process.argv[3] === "timer" ? setInterval(() => { ticks++; }, 700) : undefined;
const socket = connect(port, "127.0.0.1");
socket.on("data", (chunk) => {
  bytes += chunk.length;
});
socket.on("end", () => {
  if (timer !== undefined) clearInterval(timer);
  socket.end();
  console.log("bytes " + bytes);
  console.log("ticked " + (ticks > 0));
});
