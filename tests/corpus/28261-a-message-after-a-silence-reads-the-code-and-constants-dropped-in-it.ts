// A silence longer than the quiet drop's wait ends in a drop of code and constants (scr_async.c); the message that ends the silence, and a
// timer that ends the next one, run that code and read those constants again.
import { connect, createServer } from "node:net";

const words = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];

function describe(round: number, text: string): string {
  const parts: string[] = [];
  for (let i = 0; i < words.length; i++) {
    parts.push(words[(i + round) % words.length].toUpperCase() + ":" + (text.length * (i + 1)));
  }
  return JSON.stringify({ round, parts, date: new Date(1700000000000 + round * 86400000).toISOString(), ratio: (round + 1) / 7 });
}

let round = 0;
const server = createServer((socket) => {
  const send = (): void => {
    socket.write("message " + words[round % words.length] + " ".repeat(200) + "\n");
  };
  socket.on("data", () => {
    if (round < 4) setTimeout(send, 800);
    else socket.end();
  });
  setTimeout(send, 800);
});

server.listen(0, () => {
  const address = server.address();
  if (address === null || typeof address === "string") return;
  let pending = "";
  const client = connect(address.port, "127.0.0.1");
  client.on("data", (chunk) => {
    pending += chunk.toString();
    if (!pending.endsWith("\n")) return;
    console.log(describe(round, pending.trim()));
    pending = "";
    round++;
    client.write("ok");
  });
  client.on("end", () => {
    client.end();
    server.close();
    setTimeout(() => console.log(describe(round, "after the last silence")), 1500);
  });
});
