// A class read off a module namespace at run time and cast to a construct signature (zapo takes `ws` this way):
// `new` through it constructs, whether the slot is a local, a variable or a field, and the instance read through the
// interface is the instance itself.
interface Raw { url: string; readyState: number; onmessage: ((e: string) => void) | null; send(data: string): void }
type RawCtor = new (url: string, protocols?: string, options?: { agent?: string }) => Raw;

function pick(loaded: unknown): RawCtor | null {
  if (loaded && typeof loaded === "object") {
    const direct = (loaded as { readonly Sock?: unknown }).Sock;
    if (typeof direct === "function") return direct as RawCtor;
    const fallback = (loaded as { readonly default?: unknown }).default;
    if (typeof fallback === "function") return fallback as RawCtor;
  }
  return null;
}

class Holder {
  ctor: RawCtor | null = null;
  async load(): Promise<RawCtor> {
    const c = pick(await import("./sock.ts"));
    if (c) return c;
    throw new Error("no constructor");
  }
}

function drive(socket: Raw): void {
  socket.onmessage = (e: string) => console.log("got", e);
  socket.send("x");
  console.log(socket.url, socket.readyState);
}

async function main(): Promise<void> {
  const holder = new Holder();
  const local = await holder.load();
  drive(new local("ws://a", undefined, { agent: "g" }));
  holder.ctor = local;
  drive(new holder.ctor("ws://f", "p"));
}
main().catch((e: unknown) => console.log(String(e)));
