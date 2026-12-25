// A for-await body that destroys its stream with an error and throws it: the loop rejects, nothing is uncaught.
import { Readable } from "node:stream";
import { createServer, get } from "node:http";

async function take(stream: Readable): Promise<void> {
  for await (const _chunk of stream) {
    const error = new Error("over the cap");
    stream.destroy(error);
    throw error;
  }
}

const plain = new Readable({ read() {} });
plain.push("abc");
take(plain).then(
  () => console.log("done"),
  (e) => console.log("plain rejected", (e as Error).message, plain.destroyed),
);

const server = createServer((_q, r) => {
  r.write("x".repeat(100000));
});
server.listen(0, () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const req = get({ host: "127.0.0.1", port, path: "/" }, (res) => {
    take(res).then(
      () => console.log("done"),
      (e) => console.log("response rejected", (e as Error).message),
    );
  });
  req.on("error", (e) => console.log("req error", e.message));
  setTimeout(() => {
    console.log("end");
    process.exit(0);
  }, 400);
});
