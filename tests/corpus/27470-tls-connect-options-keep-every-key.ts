// tls.ConnectionOptions is the object itself: extra keys, a key left out against one set to undefined, delete,
// spread order, a getter, and identity after a field holds it.
import * as tls from "node:tls";

class Holder {
  opts: tls.ConnectionOptions;
  constructor(o: tls.ConnectionOptions) {
    this.opts = o;
  }
}

function show(o: tls.ConnectionOptions): void {
  console.log(o.host, o.port, "servername" in o, "ca" in o, Object.keys(o).join());
  const held = new Holder(o);
  console.log(held.opts === o, JSON.stringify(held.opts));
  const copy: tls.ConnectionOptions = { ...o, servername: "s", last: 1 };
  console.log(Object.keys(copy).join(), copy === o);
  delete copy.host;
  console.log("host" in copy, "host" in o);
  const { host, ...rest } = o;
  console.log(host, Object.keys(rest).join());
}

show(JSON.parse('{"port":2,"host":"a","mine":true,"port2":"x"}') as tls.ConnectionOptions);
show({ host: "b", servername: undefined, rejectUnauthorized: false });

let calls = 0;
const g: tls.ConnectionOptions = {
  get port() {
    calls++;
    return 5;
  },
  host: "g",
};
const copy: tls.ConnectionOptions = { ...g };
console.log(copy.port, calls);
const { port, ...others } = g;
console.log(port, calls, Object.keys(others).join());
