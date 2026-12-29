// A hint loses a field between two runs of one loop, and holds a property of its own: each call reads the hint as it is.
'use strict';

class Column {
  constructor(columnType, flags, name) {
    this.columnType = columnType;
    this.flags = flags >= 0 ? flags : undefined;
    this[name] = 'id';
  }
}
function conv(x, h) {
  return { x, type: h.columnType, seen: String(h.flags) };
}

function run(src, hints) {
  const out = new Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = conv(src[i], hints[i % 2]);
  const seen = [];
  for (let i = 0; i < out.length; i++) seen.push([out[i].x, out[i].type, out[i].seen].join(' '));
  console.log(seen.join('\n'));
}
const hints = [new Column(253, 32, 'db'), new Column(8, 0, 'table')];
const src = [1, 1, 1, 1, 2, 2];
run(src, hints);
delete hints[0].flags;
run(src, hints);
hints[0].flags = 7;
hints[1].columnType = 3;
run(src, hints);
