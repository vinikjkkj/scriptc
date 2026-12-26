// A literal's member a later write fills with an untyped value holds that value, `undefined` included.
function toName(n) {
  return "n" + n;
}
export function reply(options) {
  let remote;
  if (options.kind === 1) {
    remote = { host: toName(1), port: 2 };
    if (remote.host === "n1") {
      remote.host = options.proxy.ipaddress;
    }
  } else {
    remote = { host: toName(2), port: 3 };
  }
  return remote;
}
