Buffer.byteLength = () => 1;
const s = ["ab"].join("");
console.log(Buffer.byteLength(s, "utf8"));
