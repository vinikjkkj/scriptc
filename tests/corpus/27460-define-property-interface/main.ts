// An interface value that takes Object.defineProperty is one untyped object: a member hidden from enumeration stays
// hidden wherever the value travels, and still reads.
interface Proxy {
  host: string;
  port: number;
  userId?: string;
  password?: string;
}
function parse(user: string): { proxy: Proxy } {
  const proxy: Proxy = { host: "h", port: 1080 };
  Object.defineProperty(proxy, "userId", { value: user, enumerable: false });
  Object.defineProperty(proxy, "password", { value: user + "!", enumerable: false });
  return { proxy };
}
const { proxy } = parse("u");
function show(p: Proxy): void {
  console.log(p.host, p.port, p.userId, p.password, Object.keys(p).join(), JSON.stringify(p));
}
show(proxy);
const list: Proxy[] = [proxy];
for (const p of list) show(p);
