// A fetch() to a port nothing listens on rejects with Node's `TypeError: fetch failed` whose own non-enumerable `cause` is the connect error
// (code, errno, syscall, address, port). The TypeError itself has no code. (Not port 1: fetch refuses that one before it dials.)
import * as Net from "net";
// A privileged port nothing serves. One taken with listen(0) and closed again is handed to the next listener, and
// a program running beside this one then answers where the refusal was expected.
const port = 2;
fetch("http://127.0.0.1:" + port + "/").then(
  () => { console.log("unexpected response"); },
  (err) => {
    const e = err as any;
    console.log(e.name, "|", e.message, "| own code:", e.code);
    console.log("cause:", e.cause.name, "|", e.cause.message.replace(":" + port, ":PORT"));
    console.log("cause code/syscall/address:", e.cause.code, e.cause.syscall, e.cause.address, e.cause.port === port);
    console.log(Object.prototype.hasOwnProperty.call(e, "cause"), Object.keys(e).join(","));
  },
);
