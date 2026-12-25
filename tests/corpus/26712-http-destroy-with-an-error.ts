// destroy(err) on an http request, response and socket: the error reaches the listeners and nothing crashes.
import { createServer, get } from "node:http";

const server = createServer((q, r) => {
  const url = q.url ?? "";
  if (url === "/server-request") {
    const log: string[] = [];
    q.on("aborted", () => log.push("aborted"));
    q.on("error", (e) => log.push("error " + e.message));
    r.write("abc");
    q.destroy(new Error("qa"));
    setTimeout(() => console.log(url, log.join(" | ")), 100);
    return;
  }
  if (url === "/server-response") {
    r.destroy(new Error("sa"));
    return;
  }
  if (url !== "/hang") r.write("x".repeat(1000));
});

function run(port: number, what: string, next: () => void): void {
  const log: string[] = [];
  const path = what === "request before" ? "/hang" : what.startsWith("server") ? "/" + what.replace(" ", "-") : "/x";
  const req = get({ host: "127.0.0.1", port, path }, (res) => {
    res.on("data", () => {
      if (what === "request after") req.destroy(new Error("ra"));
      if (what === "response after") res.destroy(new Error("sa"));
      if (what === "response twice") {
        res.destroy(new Error("first"));
        res.destroy(new Error("second"));
      }
      if (what === "response plain") res.destroy();
      if (what === "socket after") res.socket.destroy(new Error("ka"));
    });
    if (what !== "response quiet") res.on("error", (e) => log.push("res error " + e.message));
    else res.on("data", () => res.destroy(new Error("quiet")));
    res.on("aborted", () => log.push("res aborted"));
    res.on("close", () => log.push("res close"));
  });
  req.on("error", (e) => log.push("req error " + e.message));
  req.on("close", () => log.push("req close"));
  if (what === "request before") req.destroy(new Error("rb"));
  setTimeout(() => {
    if (what !== "server request") console.log(what, "|", log.join(" | "));
    next();
  }, 400);
}

server.listen(0, () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const cases = [
    "request after", "response after", "response twice", "response plain",
    "response quiet", "socket after", "request before", "server request", "server response",
  ];
  let i = 0;
  const step = (): void => {
    if (i < cases.length) run(port, cases[i++]!, step);
    else process.exit(0);
  };
  step();
});
