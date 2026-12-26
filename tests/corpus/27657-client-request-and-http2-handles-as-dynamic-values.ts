/* eslint-disable @typescript-eslint/no-explicit-any -- the point is handles held as dynamic values */
// A ClientRequest and the two http2 handles cross into dynamic code by reference and come back the same object.
import * as http from "node:http";
import * as http2 from "node:http2";

const asAny = (v: unknown): any => v;
const same = (a: unknown, b: unknown): boolean => Object.is(a, b);

function request(done: () => void): void {
  const server = http.createServer((_req, res) => {
    res.end("ok");
  });
  server.listen(0, "127.0.0.1", () => {
    const a = server.address();
    const port = a !== null && typeof a === "object" ? a.port : 0;
    const req = http.request({ host: "127.0.0.1", port, agent: false }, (res) => {
      res.resume();
      res.on("end", () => server.close(done));
    });
    const holder = asAny({ req });
    console.log("request", typeof holder.req, same(holder.req, req), holder.req === holder.req);
    holder.req.end();
  });
}

function sessions(): void {
  const server = http2.createServer();
  server.on("stream", (stream) => {
    const held = asAny({ stream, session: stream.session });
    console.log("server", typeof held.stream, same(held.stream, stream), typeof held.session);
    stream.respond({ ":status": 200 });
    stream.end("h2");
  });
  server.listen(0, "127.0.0.1", () => {
    const a = server.address();
    const port = a !== null && typeof a === "object" ? a.port : 0;
    const session = http2.connect("http://127.0.0.1:" + port);
    const call = session.request({ ":path": "/" });
    const held = asAny({ session, call });
    console.log("client", typeof held.session, same(held.session, session), same(held.call, call));
    let got = "";
    call.on("data", (d) => (got += String(d)));
    call.on("end", () => {
      console.log("got", got);
      session.close();
      server.close();
    });
    call.end();
  });
}

request(sessions);
