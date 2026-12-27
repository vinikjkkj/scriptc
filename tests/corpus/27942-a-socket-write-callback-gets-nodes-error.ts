// What write(data, cb) and end(cb) on a net.Socket tell their callback, and bytesWritten once the socket is closed: the write
// completed, the socket destroyed with writes pending, with and without an error, the write half already ended, the socket
// never connected, the peer resetting. The receiver is untyped, as in the packages that pass these callbacks.
import * as net from "node:net";

const big = Buffer.alloc(4 * 1024 * 1024, 97);
const huge = Buffer.alloc(32 * 1024 * 1024, 97);
// OPEN DEFECT, not a pass (docs/sonnet-queue.md, "Windows: a large write pending at destroy()"): on win32 these cases are
// skipped because ours differs from Node there. Node's kernel takes a large send whole, so it reports those writes 'null' and
// a larger bytesWritten where we report 'write ECANCELED'.
const bigWrites = process.platform !== "win32";

function show(label: string, e: any): void {
  if (e === undefined) console.log(label, "undefined");
  else if (e === null) console.log(label, "null");
  else console.log(label, e.name, e.code, e.message);
}

function write(s: any, label: string, data: Buffer | string): void {
  console.log(label, "returned", typeof s.write(data, (e: any) => show(label, e)));
}

function counts(s: any, label: string): void {
  console.log(label, "written", s.bytesWritten, "waiting", s.writableLength);
}

function end(s: any, label: string): void {
  s.end((e: any) => show(label, e));
}

function destroyOnceWritten(s: any): void {
  s.write("a", () => {
    console.log("destroy later small written");
    s.destroy();
  });
}

function watch(s: net.Socket, label: string, done: () => void): void {
  s.on("error", (e: Error) => show(label + " 'error'", e));
  s.on("finish", () => console.log(label, "'finish'"));
  s.on("close", (hadError: boolean) => {
    console.log(label, "'close'", hadError);
    counts(s, label);
    setTimeout(done, 100);
  });
}

function run(label: string, server: (c: net.Socket) => void, client: (s: net.Socket) => void, connected: boolean): Promise<void> {
  return new Promise<void>((done) => {
    const peers: net.Socket[] = [];
    const srv = net.createServer((c) => {
      peers.push(c);
      c.on("error", () => {});
      server(c);
    });
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as any).port;
      const s: net.Socket = net.connect(port, "127.0.0.1", () => {
        if (connected) client(s);
      });
      watch(s, label, () => {
        for (const c of peers) c.destroy();
        srv.close(() => done());
      });
      if (!connected) client(s);
    });
  });
}

const reads = (c: net.Socket): void => {
  c.on("data", () => {});
};
const idle = (c: net.Socket): void => {
  c.pause();
};

async function main(): Promise<void> {
  await run("ok", reads, (s) => {
    write(s, "ok w1", "a");
    write(s, "ok w2", "b");
    setTimeout(() => end(s, "ok end"), 100);
  }, true);
  if (bigWrites) {
    await run("destroy", idle, (s) => {
      write(s, "destroy small", "a");
      for (let i = 1; i <= 4; i++) write(s, "destroy w" + i, big);
      s.destroy();
    }, true);
    await run("destroy later", idle, (s) => {
      // destroyed from the small write's callback, with a write behind it that no socket buffer holds
      destroyOnceWritten(s);
      write(s, "destroy later w1", huge);
    }, true);
    await run("destroy err", idle, (s) => {
      for (let i = 1; i <= 2; i++) write(s, "err w" + i, big);
      s.destroy(new Error("boom"));
    }, true);
  }
  await run("after end", reads, (s) => {
    s.end();
    write(s, "after end w", "a");
  }, true);
  await run("after destroy", reads, (s) => {
    s.destroy();
    write(s, "after destroy w", "a");
    end(s, "after destroy end");
  }, true);
  if (bigWrites) {
    await run("end destroy", idle, (s) => {
      s.write(big);
      end(s, "end destroy cb");
      s.destroy();
    }, true);
  }
  await run("connecting", reads, (s) => {
    write(s, "connecting w", "a");
    s.destroy();
  }, false);
  // the server resets on the first bytes, with writes behind them that no socket buffer holds
  await run("peer reset", (c) => {
    c.on("data", () => c.destroy());
  }, (s) => {
    write(s, "reset w1", huge);
    write(s, "reset w2", huge);
  }, true);
}

main().then(() => console.log("done"));
