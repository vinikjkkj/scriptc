const open: any = {};
Object.assign(open, JSON.parse('{"a":1}'));
const w = Buffer.from([7, 254, 1]);
const off: any = "1";
try {
  console.log("any string offset", w.readUInt8(off));
} catch (e) {
  console.log((e as { code?: string }).code);
}
