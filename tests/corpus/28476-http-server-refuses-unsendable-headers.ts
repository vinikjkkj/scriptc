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
  } else if (req.url === "/fresh") {
    // nothing was set before: a writeHead that throws leaves no header behind
    attempt("fresh object", () => res.writeHead(200, { "x-first": "1", "x-bad": "2\r\n" }));
    attempt("fresh reason", () => res.writeHead(200, "no\n", { "x-second": "1" }));
    res.statusMessage = "OK";
    res.end("fresh");
  } else if (req.url === "/kept") {
    // after a setHeader the object is applied one name at a time, so the names before the bad one stay
    res.setHeader("x-prior", "1");
    attempt("kept object", () => res.writeHead(200, { "x-third": "1", "x-bad": "2\r\n" }));
    res.end("kept");
  }
});

function ask(port: number, path: string, then: () => void): void {
  const sock = net.connect(port, "127.0.0.1", () => {
    sock.write("GET " + path + " HTTP/1.1\r\nHost: t\r\nConnection: close\r\n\r\n");
  });
  let got = "";
  sock.on("data", (d: Buffer) => {
    got += d.toString("latin1");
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
  const port = (server.address() as any).port;
  ask(port, "/set", () => ask(port, "/head", () => ask(port, "/fresh", () => ask(port, "/kept", () => server.close()))));
});
