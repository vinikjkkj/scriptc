// server: unread bodies, then the next request on the same connection
import http from "node:http";
import net from "node:net";
const server = http.createServer(async (req, res) => {
  console.log("request", req.url);
  if (req.url === "/big-skip") {
    await new Promise<void>((r) => setTimeout(r, 10));
    res.end("skipped");
    return;
  }
  if (req.url === "/skip") {
    res.end("skipped-now");
    return;
  }
  let text = "";
  await null;
  req.on("data", (c: Buffer) => { text += c.toString(); });
  req.on("end", () => res.end("read " + text));
});
server.listen(0, () => {
  const c = net.connect((server.address() as any).port);
  const one = (path: string, body: string): string =>
    "POST " + path + " HTTP/1.1\r\nHost: x\r\nContent-Length: " + String(body.length) + "\r\n\r\n" + body;
  let got = "";
  let step = 0;
  const steps = [one("/skip", "abc"), one("/big-skip", "y".repeat(300000)), one("/a", "hello"), one("/b", "")];
  const want = ["skipped-now", "skipped", "read hello", "read "];
  c.on("data", (d: Buffer) => {
    got += d.toString();
    if (got.endsWith(want[step]) && step < steps.length) {
      console.log("answer", want[step]);
      got = "";
      step++;
      if (step < steps.length) c.write(steps[step]);
      else { c.end(); server.close(); }
    }
  });
  c.write(steps[0]);
});
