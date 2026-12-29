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
  console.log(("url" in r ? "U" : "-") + ("n" in r ? "N" : "-") + "|" + (r.url ?? "none") + "|" + String(r.n ?? 0));
}
function mid(s: S): void {
  console.log(s.m ? "m" : "-");
  use(s);
}
function run(e: E): void {
  mid(e);
  console.log((e.url ?? "none") + "|" + String(e.n ?? 0) + "|" + e.k);
}
run({ k: "a", url: "u", n: 1, m: new http.Agent() });
run({ k: "b" });
