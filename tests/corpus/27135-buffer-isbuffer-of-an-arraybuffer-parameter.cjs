/**
 * @param {*} data
 * @return {Buffer}
 */
function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  let buf;
  if (data instanceof ArrayBuffer) buf = Buffer.from(data);
  else buf = Buffer.from(data);
  return buf;
}
/** @param {Blob} b */
function get(b) {
  b.arrayBuffer().then((ab) => console.log(toBuffer(ab).toString()));
}
get(new Blob(['xyz']));
console.log(toBuffer('s').toString());
