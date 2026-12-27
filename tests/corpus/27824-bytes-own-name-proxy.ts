// A Proxy over a Buffer, called through a typed variable: the get trap decides the method.
const target = Buffer.from("abc");
const seen: string[] = [];
const wrapped = new Proxy(target, {
  get(t: any, key: string | symbol): unknown {
    seen.push(String(key));
    if (key === "toString") return () => "trapped";
    return Reflect.get(t, key);
  },
}) as Buffer;
function read(b: Buffer): string {
  return b.toString();
}
console.log(read(wrapped), read(target), seen.join(","));
