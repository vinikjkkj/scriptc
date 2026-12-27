// `...(c ? source : null)` spreads nothing when c is false, as `{}` does; so does `undefined`.
interface Options {
  host?: string;
  port: number;
  secure?: boolean;
  headers: string;
  path: string;
}

function omit(o: Options): { port: number; secure?: boolean; path: string } {
  return { port: o.port, secure: o.secure, path: o.path };
}

function connectOptions(opts: Options | undefined, host: string): void {
  const built = {
    alpn: ["http/1.1"],
    ...(opts ? omit(opts) : null),
    host,
  };
  console.log(JSON.stringify(built));
}

connectOptions({ port: 1, secure: true, headers: "h", path: "/p" }, "a");
connectOptions(undefined, "b");

const extra = { x: 1, y: "two" };
for (const on of [true, false]) {
  const viaUndefined = { a: 0, ...(on ? extra : undefined), z: 3 };
  const inverted = { a: 0, ...(on ? null : extra), z: 3 };
  console.log(JSON.stringify(viaUndefined), JSON.stringify(inverted), Object.keys(viaUndefined).join(","));
}
