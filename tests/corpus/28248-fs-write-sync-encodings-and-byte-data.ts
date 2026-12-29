// Corpus 28248: writeFileSync/appendFileSync encodings (spelled as the third argument or in the options) over string and byte data.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const dir: string = mkdtempSync(tmpdir() + "/w28248-");
const file: string = dir + "/f";
const hex = (tag: string): void => console.log(tag, readFileSync(file).toString("hex"));

writeFileSync(file, "héllo€", "utf8");
hex("utf8");
writeFileSync(file, "héllo", "latin1");
hex("latin1");
writeFileSync(file, "aGVsbG8=", "base64");
hex("base64");
writeFileSync(file, "00ff7a", "hex");
hex("hex");
writeFileSync(file, "hé", { encoding: "latin1" });
hex("latin1-options");
appendFileSync(file, "aGk=", { encoding: "base64" });
hex("base64-append");
appendFileSync(file, "0102", "hex");
hex("hex-append");
const encoding: "latin1" | "hex" = process.argv.length > 100 ? "latin1" : "hex";
writeFileSync(file, "cafe", encoding);
hex("variable-encoding");
writeFileSync(file, Buffer.from([0, 1, 255]), { mode: 0o600 });
hex("buffer-options");
writeFileSync(file, new Uint8Array([65, 66]), "latin1");
hex("u8-encoding");
appendFileSync(file, new Uint8Array([67]));
hex("u8-append");
const either: string | Uint8Array = process.argv.length > 100 ? "text" : new Uint8Array([9, 8]);
writeFileSync(file, either);
hex("either-bytes");
appendFileSync(file, either, "utf8");
hex("either-append");
rmSync(dir, { recursive: true, force: true });
