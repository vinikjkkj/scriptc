interface Opts { host: string; port: number; tls?: { servername: string }; seen?: number }
class Base {
  run(options: any, cb: any): void { cb(null, options.host); }
  start(): void {
    const o: any = JSON.parse('{"host":"h","port":1,"tls":{"servername":"s"}}');
    this.run(o, (e: any, v: any) => console.log(e, v, o.seen, o.tls.servername, o.added));
  }
}
class Sub extends Base {
  override run(options: Opts, cb: (e: Error | null, v?: string) => void): void {
    options.seen = options.port + 1;
    if (options.tls) options.tls.servername = "changed";
    const copy = { ...options, host: "x" };
    (options as any).added = copy.host;
    super.run(options, cb);
  }
}
const s = new Sub();
s.start();
