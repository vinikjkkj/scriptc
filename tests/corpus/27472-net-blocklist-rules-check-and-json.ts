// net.BlockList on its own: the three kinds of rule, check() over IPv4, IPv6 and IPv4-mapped IPv6, the rules and
// JSON forms, what inspect prints, and the errors with their codes.
import * as net from "node:net";

const list = new net.BlockList();
list.addAddress("1.2.3.4");
list.addAddress("0:0:0:0:0:0:0:1", "IPv6");
list.addRange("10.0.0.1", "10.0.0.9");
list.addSubnet("192.168.0.0", 16);
list.addSubnet("fe80::", 10, "ipv6");
list.addAddress("::ffff:9.9.9.9", "ipv6");
console.log(list);
console.log(list.rules.length, list.rules[0]);
console.log(JSON.stringify(list));
console.log(net.BlockList.isBlockList(list), net.BlockList.isBlockList({}), net.BlockList.isBlockList(1));

const cases: [string, string][] = [
  ["1.2.3.4", "ipv4"], ["1.2.3.5", "ipv4"], ["::ffff:1.2.3.4", "ipv6"], ["::ffff:102:304", "IPV6"],
  ["1.2.3.4", "ipv6"], ["::1", "ipv6"], ["::2", "ipv6"], ["10.0.0.1", "ipv4"], ["10.0.0.9", "ipv4"],
  ["10.0.0.10", "ipv4"], ["10.0.0.0", "ipv4"], ["::ffff:10.0.0.5", "ipv6"], ["192.168.255.255", "ipv4"],
  ["192.169.0.0", "ipv4"], ["::ffff:192.168.1.1", "ipv6"], ["fe80::1", "ipv6"], ["febf::1", "ipv6"],
  ["fec0::1", "ipv6"], ["9.9.9.9", "ipv4"], ["::ffff:9.9.9.9", "ipv6"], ["garbage", "ipv4"], ["1.2.3.4", "ipv9"],
];
for (const [address, family] of cases) console.log(address, family, list.check(address, family));
console.log(list.check("1.2.3.4"));

const copy = new net.BlockList();
copy.fromJSON(list.toJSON());
console.log(copy.rules.length, copy.check("10.0.0.2"), copy.check("fe80::2", "ipv6"), copy.check("8.8.8.8"));
const parsed = new net.BlockList();
parsed.fromJSON('["Address: IPv4 1.1.1.1","junk","Range: IPv4 1.0.0.1-1.0.0.2"]');
console.log(parsed.rules);

function attempt(label: string, f: () => void): void {
  try {
    f();
    console.log(label, "ok");
  } catch (e) {
    const err = e as Error & { code?: string };
    console.log(label, err.name, err.code, err.message);
  }
}
const loose: any = new net.BlockList();
attempt("address", () => loose.addAddress("x"));
attempt("family", () => loose.addAddress("1.1.1.1", "ipv9"));
attempt("number", () => loose.addAddress(5));
attempt("check number", () => loose.check(5));
attempt("reversed", () => loose.addRange("10.0.0.9", "10.0.0.1"));
attempt("prefix 4", () => loose.addSubnet("10.0.0.0", 33));
attempt("prefix 6", () => loose.addSubnet("::", 129, "ipv6"));
attempt("prefix type", () => loose.addSubnet("10.0.0.0", "8"));
attempt("data", () => loose.fromJSON(5));
attempt("data items", () => loose.fromJSON([5]));
console.log(loose.rules.length);
