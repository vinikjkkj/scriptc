// A field an object literal starts as a string, later assigned a property that may be absent (socks: a proxy's bind
// address 0.0.0.0 is replaced by `proxy.ipaddress`): Node stores undefined.
function toIp(n) { return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join("."); }
class C {
  constructor(options) { this.options = options; }
  run(n) {
    const remoteHost = { port: 1080, host: toIp(n) };
    if (remoteHost.host === "0.0.0.0") {
      remoteHost.host = this.options.proxy.ipaddress;
    }
    return remoteHost;
  }
}
const c = new C(JSON.parse('{"proxy":{"host":"h","port":1}}'));
console.log(JSON.stringify(c.run(0)), c.run(0).host, JSON.stringify(c.run(1)));

const counters = { seen: 0, last: true };
const bag = JSON.parse('{"n":"x"}');
counters.seen = bag.n;
counters.last = bag.missing;
console.log(counters.seen, counters.last, typeof counters.last);
