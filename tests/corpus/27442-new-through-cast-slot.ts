// `new` through a construct-signature slot that holds a function which crossed `unknown`: a class constructs (and may
// throw from its constructor), a class value put there directly still does.
interface Raw { url: string; readyState: number; onmessage: ((e: string) => void) | null; send(data: string): void }
type Ctor = new (url: string) => Raw;

class Sock {
  url: string;
  readyState = 0;
  onmessage: ((e: string) => void) | null = null;
  constructor(url: string) {
    if (url === "") throw new Error("no url");
    this.url = url;
  }
  send(data: string): void {
    this.readyState++;
    if (this.onmessage) this.onmessage("echo " + data);
  }
}

function hide(value: unknown): unknown {
  return value;
}

function drive(socket: Raw): void {
  socket.onmessage = (e: string) => console.log("got", e);
  socket.send("a");
  console.log(socket.url, socket.readyState);
}

const crossed = hide(Sock) as Ctor;
drive(new crossed("one"));
for (let i = 0; i < 3; i++) console.log(new crossed(String(i)).url);
try {
  new crossed("");
} catch (error) {
  console.log(String(error));
}
const direct: Ctor = Sock;
drive(new direct("two"));
const made = hide((url: string) => new Sock(url)) as (url: string) => Raw;
drive(made("three"));
