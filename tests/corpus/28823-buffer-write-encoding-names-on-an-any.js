// write(string, ..., encoding) and ucs2Write on a receiver the compiler knows nothing about: the encoding name is
// read as Node reads it, whatever its case and alias, and an unknown one throws.
function show(label, f) {
  const buf = Buffer.alloc(8);
  try {
    console.log(label, "ret", f(buf), buf.toString("hex"));
  } catch (e) {
    console.log(label, e.name, e.code, e.message, buf.toString("hex"));
  }
}
const names = JSON.parse('["ucs2","UCS-2","utf16le","UTF-16LE","binary","BASE64","Hex","utf-8","bogus",""]');
for (const name of names) {
  const text = name.toLowerCase() === "base64" ? "YWJjZGVm" : name === "Hex" ? "616263" : "abé";
  show(name + " (s, enc)", (b) => b.write(text, name));
  show(name + " (s, off, enc)", (b) => b.write(text, 1, name));
  show(name + " (s, off, len, enc)", (b) => b.write(text, 1, 4, name));
}
show("ucs2Write", (b) => b.ucs2Write("abé", 0, 8));
show("ucs2Write odd", (b) => b.ucs2Write("abé", 1, 5));
