// Corpus 28247: writeFileSync/appendFileSync with options: the creation mode and the umask (read back by stat), an existing file
// keeping its mode, flags, options held in a variable. No path is printed.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const dir: string = mkdtempSync(tmpdir() + "/w28247-");
const at = (name: string): string => dir + "/" + name;
const mode = (name: string): string => (statSync(at(name)).mode & 0o777).toString(8);
const fail = (tag: string, e: unknown): void => {
  const err = e as NodeJS.ErrnoException;
  console.log(tag, err.code, err.syscall, err.message.split(" '")[0]);
};

const before = process.umask(0o022);
writeFileSync(at("a"), "alpha", { encoding: "utf8", mode: 0o600 });
console.log("new", mode("a"), readFileSync(at("a"), "utf8"));
writeFileSync(at("a"), "beta", { encoding: "utf8", mode: 0o644 });
console.log("existing", mode("a"), readFileSync(at("a"), "utf8"));
appendFileSync(at("a"), "+1", { mode: 0o666 });
console.log("append-existing", mode("a"), readFileSync(at("a"), "utf8"));
appendFileSync(at("b"), "made", { encoding: "utf8", mode: 0o640 });
console.log("append-new", mode("b"), readFileSync(at("b"), "utf8"));
appendFileSync(at("b"), "-tail", "utf8");
appendFileSync(at("b"), Buffer.from("-bytes"));
console.log("appended", readFileSync(at("b"), "utf8"));

process.umask(0o027);
writeFileSync(at("u1"), "x", { flag: "w" });
writeFileSync(at("u2"), "x", { mode: 0o777 });
appendFileSync(at("u3"), "x", {});
console.log("umask", mode("u1"), mode("u2"), mode("u3"));
process.umask(before);

writeFileSync(at("f"), "one", { flag: "w" });
writeFileSync(at("f"), "-two", { flag: "a" });
console.log("flag-a", readFileSync(at("f"), "utf8"));
try {
  writeFileSync(at("f"), "never", { flag: "wx" });
} catch (e) {
  fail("wx", e);
}
try {
  appendFileSync(at("f"), "never", { flag: "ax" });
} catch (e) {
  fail("ax", e);
}
writeFileSync(at("g"), "fresh", { flag: "wx", mode: 0o400 });
console.log("wx-new", mode("g"), readFileSync(at("g"), "utf8"));
console.log("kept", readFileSync(at("f"), "utf8"));
try {
  writeFileSync(at("none/x"), "y", { mode: 0o600 });
} catch (e) {
  fail("enoent", e);
}

const held = { encoding: "utf8" as const, mode: 0o600 };
writeFileSync(at("h"), "held", held);
appendFileSync(at("h"), "+held", held);
console.log("held", mode("h"), readFileSync(at("h"), "utf8"));
const flagged: { flag: string; flush: boolean } = { flag: "a", flush: true };
writeFileSync(at("h"), "+flagged", flagged);
console.log("flagged", readFileSync(at("h"), "utf8"));
rmSync(dir, { recursive: true, force: true });
