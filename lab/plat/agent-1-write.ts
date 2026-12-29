import http from "node:http";
interface S {
  url?: string;
  n?: number;
  m?: http.Agent;
}
interface E extends S {
  k: string;
}
type P = Pick<S, "url" | "n">;
function use(r: P): void {
  r.url = "w"; r.n = 7;
  console.log((r.url ?? "none") + "|" + String(r.n));
}
function run(e: E): void {
  use(e);
  console.log((e.url ?? "none") + "|" + String(e.n ?? 0) + "|" + e.k);
}
run({ k: "a", url: "u", n: 1, m: new http.Agent() });
run({ k: "b" });
