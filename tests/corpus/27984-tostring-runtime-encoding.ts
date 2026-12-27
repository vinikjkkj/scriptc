// `buf.toString(encoding, start, end)` with the name held in a variable and numeric bounds: every alias, the window rules
// and the unknown name, which an empty window never looks at.
class Reader {
  offset = 0;
  encoding: BufferEncoding = "utf-8";
  buffer: Buffer;
  constructor(buffer: Buffer) {
    this.buffer = buffer;
  }
  string(length: number): string {
    const result = this.buffer.toString(this.encoding, this.offset, this.offset + length);
    this.offset += length;
    return result;
  }
  cstring(): string {
    const start = this.offset;
    let end = start;
    while (this.buffer[end++] !== 0);
    this.offset = end;
    return this.buffer.toString(this.encoding, start, end - 1);
  }
}
const bytes = Buffer.from("héllo\0world €\0AB\xff\x80", "utf8");
const reader = new Reader(bytes);
console.log(reader.cstring(), reader.string(5), reader.string(4), reader.cstring());

function show(name: string, start: number, end: number): void {
  try {
    console.log(JSON.stringify(name), start, end, JSON.stringify(bytes.toString(name as BufferEncoding, start, end)));
  } catch (error) {
    const caught = error as { name: string; code: string; message: string };
    console.log(JSON.stringify(name), start, end, caught.name, caught.code, caught.message);
  }
}
const names = [
  "utf8", "UTF8", "utf-8", "Utf-8", "hex", "HEX", "base64", "Base64Url", "latin1", "binary", "ascii", "ASCII",
  "ucs2", "UCS-2", "utf16le", "UTF-16LE", "utf32", "", "u", "utf-8 ", "averylongencodingname",
];
for (const name of names) show(name, 1, 9);
const bounds = [-5, 0, 1.9, 7, bytes.length - 1, bytes.length, bytes.length + 3, NaN, Infinity, -Infinity];
for (const start of bounds) for (const end of bounds) show("latin1", start, end);
show("nope", 4, 4);
show("nope", 9, 2);
show("nope", bytes.length, bytes.length + 1);

const encoding: string = ["hex", "base64"][bytes.length % 2]!;
console.log(bytes.toString(encoding as BufferEncoding));
console.log(bytes.toString(encoding as BufferEncoding, 3));

let total = 0;
for (let i = 0; i < 2000; i += 1) {
  const row = new Reader(bytes);
  total += row.cstring().length + row.string(5).length;
}
console.log(total);
