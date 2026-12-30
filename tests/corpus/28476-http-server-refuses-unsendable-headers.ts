// A header value or reason phrase holding CR LF would add lines to the response. Node refuses it before anything goes out.
import * as http from "node:http";
import * as net from "node:net";

function attempt(label: string, run: () => void): void {
  try {
    run();
    console.log(label, "accepted");
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    console.log(label, err.name, err.code, err.message);
  }
}

const server = http.createServer((req, res) => {
  if (req.url === "/set") {
    attempt("value", () => res.setHeader("x-a", "1\r\nx-injected: 1"));
    attempt("name", () => res.setHeader("x bad", "1"));
    attempt("empty name", () => res.setHeader("", "1"));
    attempt("del", () => res.setHeader("x-b", "a\x7fb"));
    attempt("wide", () => res.setHeader("x-c", "aĀb"));
    attempt("latin and tab", () => res.setHeader("x-ok", "a\té~"));
    res.end("set");
  } else if (req.url === "/head") {
    attempt("writeHead value", () => res.writeHead(200, { "x-w": "1\nx-injected: 2" }));
    attempt("writeHead reason", () => res.writeHead(200, "OK\r\nx-injected: 3"));
    console.log("sent", res.headersSent);
    res.statusMessage = "OK\rx-injected: 4";
    attempt("end", () => res.end("never"));
    console.log("sent", res.headersSent);
    res.statusMessage = "Fine";
    res.end("head");
  }
});

function ask(port: number, path: string, then: () => void): void {
  const sock = net.connect(port, "127.0.0.1", () => {
    sock.write("GET " + path + " HTTP/1.1\r\nHost: t\r\nConnection: close\r\n\r\n");
  });
  let got = "";
  sock.setEncoding("utf8");
  sock.on("data", (d: string) => {
    got += d;
  });
  sock.on("end", () => {
    const lines = got.split("\r\n");
    console.log(lines[0]);
    console.log(lines.filter((l) => l.startsWith("x")).join(" | "));
    console.log("injected", got.indexOf("x-injected") >= 0);
    then();
  });
}

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as net.AddressInfo).port;
  ask(port, "/set", () => ask(port, "/head", () => server.close()));
});
