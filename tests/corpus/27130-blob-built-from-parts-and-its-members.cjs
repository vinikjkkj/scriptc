const b = new Blob(['ab', Buffer.from('cd')], { type: 'Text/X' });
console.log(typeof b, b.size, b.type, b instanceof Blob, Object.prototype.toString.call(b), b[Symbol.toStringTag]);
console.log(typeof b.arrayBuffer, typeof b.stream, b.slice(1, 3).size);
b.arrayBuffer().then((a) => console.log(Buffer.from(a).toString()));
b.text().then((t) => console.log(t));
