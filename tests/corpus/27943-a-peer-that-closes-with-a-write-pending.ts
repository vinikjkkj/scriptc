// A peer that closes while a write is still pending, with a reset (unread bytes) or a FIN: what the writer is told, and the
// order of 'data', 'end', 'error', 'close' and the write callback. And a client that destroys inside its own 'data' listener.
import * as net from "node:net";

const big = Buffer.alloc(8 * 1024 * 1024, 97);

function told(label: string, e: any): string {
  if (e === undefined) return label + " undefined";
  if (e === null) return label + " null";
  return [label, e.name, e.code, e.syscall, e.message].map((part) => String(part)).join(" ");
}

function show(label: string, e: any): void {
  console.log(told(label, e));
}

function write(s: any, label: string, data: Buffer | string): void {
  s.write(data, (e: any) => show(label, e));
}

function writeThen(s: any, done: (e: any) => void): void {
  s.write("late", done);
}

// anySize: the peer has more on the way than one read takes, and how much the first read brings is the kernel's choice
function watch(s: net.Socket, label: string, done: () => void, anySize: boolean): void {
  let got = 0;
  s.on("data", (d: Buffer) => {
    got += d.length;
  });
  s.on("end", () => console.log(label, "'end' after", got));
  s.on("error", (e: Error) => show(label + " 'error' after " + got, e));
  s.on("close", (hadError: boolean) => {
    console.log(label, "'close'", hadError, "got", anySize ? got > 0 : got);
    setTimeout(done, 100);
  });
}

// keep: the server's side still has something to say once the client has closed, so it is left to close by itself
function run(label: string, server: (c: net.Socket) => void, client: (s: net.Socket) => void, keep = false, anySize = false): Promise<void> {
  return new Promise<void>((done) => {
    const peers: net.Socket[] = [];
    const srv = net.createServer((c) => {
      peers.push(c);
      server(c);
    });
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as any).port;
      const s: net.Socket = net.connect(port, "127.0.0.1", () => client(s));
      watch(s, label, () => {
        if (!keep) for (const c of peers) c.destroy();
        srv.close(() => done());
      }, anySize);
    });
  });
}

const quiet = (c: net.Socket): void => {
  c.on("error", () => {});
};

// Unread bytes at a destroy() are what makes it a reset, with none the peer is told a FIN: hold the thread while the
// kernel brings more of them, or which one the peer hears is a race.
function arrive(): void {
  const until = Date.now() + 300;
  while (Date.now() < until);
}

// The server closes on the first chunk while the client still has bytes on the way: what each side is told.
function early(how: string, answer: string): (c: net.Socket) => void {
  return (c) => {
    quiet(c);
    let first = true;
    c.on("data", () => {
      if (!first) return;
      first = false;
      // before the answer: the client runs on this thread, so it cannot read between the answer and the reset
      if (how === "destroy") arrive();
      if (answer !== "") c.write(answer);
      if (how === "destroy") c.destroy();
      else c.end();
    });
  };
}

async function main(): Promise<void> {
  for (const [how, answer] of [["destroy", ""], ["destroy", "no"], ["end", ""], ["end", "no"]] as const) {
    const label = how + (answer === "" ? "" : " answer");
    await run(label, early(how, answer), (s) => {
      write(s, label + " w1", big);
    });
  }
  // the client destroys inside its own 'data' listener, then the server writes: with nothing unread, and with more on the way.
  // The server writes from its 'close', and its lines are printed after the client's: nothing orders the two sides.
  for (const [label, size] of [["client all read", 4], ["client unread", 4 * 1024 * 1024]] as const) {
    const said: string[] = [];
    let spoke: () => void = () => {};
    const settled = new Promise<void>((done) => {
      spoke = done;
    });
    await run(label, (c) => {
      c.on("data", () => {});
      c.on("end", () => said.push(label + " server 'end'"));
      c.on("error", (e: Error) => said.push(told(label + " server 'error'", e)));
      c.on("close", () =>
        writeThen(c, (e: any) => {
          said.push(told(label + " server w", e));
          spoke();
        }),
      );
      c.write(Buffer.alloc(size, 98));
    }, (s) => {
      s.once("data", () => {
        if (size > 4) arrive();
        s.destroy();
      });
    }, true, size > 4);
    await settled;
    console.log(said.join("\n"));
  }
  console.log("done");
}

main();
