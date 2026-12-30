import { createConnection } from "node:net";

function asAny(x: unknown): any {
  return x;
}

const s = createConnection(1, "127.0.0.1");
s.on("error", (e: Error) => {
  const x = e as NodeJS.ErrnoException;
  console.log("errno view", x.code, x.errno, x.syscall, x.message);
  const a = asAny(e);
  console.log("any view", a.code, a.errno, a.syscall, a.address, a.port);
});
