import net from "node:net";
interface S {
  url?: string;
  n?: number;
  m?: net.Socket;
}
interface E extends S {
  k: string;
}
type P = Pick<S, "url" | "n">;
function use(r: P): void {
  console.log(("url" in r ? "U" : "-") + ("n" in r ? "N" : "-") + "|" + (r.url ?? "none") + "|" + String(r.n ?? 0));
}
function run(e: E): void {
  use(e);
  console.log((e.url ?? "none") + "|" + String(e.n ?? 0) + "|" + e.k);
}
run({ k: "a", url: "u", n: 1, m: new net.Socket() });
run({ k: "b" });
