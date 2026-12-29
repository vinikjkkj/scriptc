// The result of each call holds a method read at that moment. Some calls replace it, on the prototype or as an own key, and one changes a
// property of the method: a later equal call must hand out what is read then.
'use strict';

class Writer {
  text(v) {
    return 'first:' + v + ':' + Writer.prototype.text.tag;
  }
  num(v) {
    return 'num:' + v;
  }
}
Writer.prototype.text.tag = 't0';
const own = new Writer();

function conv(x) {
  if (x === 'assign') Writer.prototype.text = function (v) { return 'assigned:' + v; };
  if (x === 'define') Object.defineProperty(Writer.prototype, 'text', { value: function (v) { return 'defined:' + v; }, writable: true, configurable: true });
  if (x === 'own') own.num = function (v) { return 'own:' + v; };
  if (x === 'owndefine') Object.defineProperty(own, 'num', { value: function (v) { return 'owndefined:' + v; }, writable: true, configurable: true });
  if (x === 'tag') Writer.prototype.text.tag = 't1';
  return { value: x, writer: Writer.prototype.text, num: own.num };
}

function run(src) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push(out[i].writer.call(own, out[i].value) + ' ' + out[i].num.call(own, out[i].value));
  console.log(seen.join('\n'));
}
console.log(conv('a').writer === Writer.prototype.text, conv('a').writer === conv('a').writer, conv('a').writer.tag);
run(['a', 'a', 'a', 'tag', 'a', 'a', 'own', 'a', 'a', 'owndefine', 'a', 'a', 'assign', 'a', 'a', 'define', 'a', 'a']);
