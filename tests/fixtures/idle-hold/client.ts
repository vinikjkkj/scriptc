// A connected program that only receives (tests/harness/idle-hold.test.ts feeds it).
import { connect } from "node:net";

const port = Number(process.argv[2]);
let bytes = 0;
const socket = connect(port, "127.0.0.1");
socket.on("data", (chunk) => {
  bytes += chunk.length;
});
socket.on("end", () => {
  socket.end();
  console.log("bytes " + bytes);
});
