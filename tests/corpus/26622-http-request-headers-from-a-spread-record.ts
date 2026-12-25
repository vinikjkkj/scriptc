// `http.request(url, { headers: { ...headers, "content-length": n } })`: the spread record's keys in order, the later key winning.
import * as http from "node:http";

const server = http.createServer((req, res) => {
  const seen = req.rawHeaders;
  const names: string[] = [];
  for (let i = 0; i < seen.length; i += 2) {
    const name = seen[i]!;
    if (name.startsWith("x-") || name === "content-length") names.push(name + "=" + seen[i + 1]!);
  }
  let body = "";
  req.on("data", (c) => (body += String(c)));
  req.on("end", () => res.end(names.join(",") + " " + body));
});

function post(port: number, headers: Readonly<Record<string, string>>, body: string): Promise<string> {
  return new Promise<string>((resolve) => {
    const req = http.request(
      "http://127.0.0.1:" + port + "/q",
      { method: "POST", headers: { ...headers, "x-last": "z", "content-length": String(body.length) } },
      (res) => {
        let text = "";
        res.on("data", (c) => (text += String(c)));
        res.on("end", () => resolve(text));
      },
    );
    req.end(body);
  });
}

server.listen(0, () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  void (async () => {
    console.log(await post(port, { "x-a": "1", "x-b": "2" }, "hello"));
    console.log(await post(port, { "x-last": "overridden", "content-length": "999" }, "hi"));
    console.log(await post(port, {}, ""));
    server.close();
  })();
});
