// `set.values().next().value`, the first element read off an iterator nothing else holds.
/** @param {Set} protocols */
function pick(protocols, handle) {
  const protocol = handle ? handle(protocols) : protocols.values().next().value;
  if (protocol) console.log('picked', protocol);
  console.log(protocols.values().next().done, protocols.keys().next().value);
}
const s = new Set();
s.add('a');
s.add('b');
pick(s);
pick(new Set());
pick(s, (p) => 'h' + p.size);
s.delete('a');
console.log(s.values().next().value);
const m = new Map([['k', 1], ['l', 2]]);
m.delete('k');
console.log(m.keys().next().value, m.values().next().value, m.values().next().done);
