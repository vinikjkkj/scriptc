// http.request({ createConnection }) dials through the caller's own function, with and without a response callback.
import * as http from "node:http";
import * as net from "node:net";

const server = http.createServer((req, res) => {
  res.end("echo " + req.url);
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const dial = () => {
    console.log("dial");
    return net.connect(port, "127.0.0.1");
  };
  const first = http.request({ createConnection: dial, path: "/with-callback" }, (res) => {
    let got = "";
    res.on("data", (d: Buffer) => { got += String(d); });
    res.on("end", () => {
      console.log(res.statusCode, got);
      const second = http.request({ createConnection: dial, path: "/with-listener" });
      second.on("response", (r) => {
        let text = "";
        r.on("data", (d: Buffer) => { text += String(d); });
        r.on("end", () => {
          console.log(r.statusCode, text);
          server.close();
        });
      });
      second.end();
    });
  });
  first.end();
});
