// Corpus 28249: fs/promises writeFile/appendFile with options, encodings and byte data; failures reject.
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { appendFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

const dir: string = mkdtempSync(tmpdir() + "/w28249-");
const at = (name: string): string => dir + "/" + name;
const mode = (name: string): string => (statSync(at(name)).mode & 0o777).toString(8);
const text = (name: string): string => readFileSync(at(name), "utf8");
const fail = (tag: string, e: unknown): void => {
  const err = e as NodeJS.ErrnoException;
  console.log(tag, err.code, err.syscall, err.message.split(" '")[0]);
};

async function save(path: string, value: { id: number; name: string }): Promise<void> {
  await writeFile(path, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
}

async function main(): Promise<void> {
  process.umask(0o022);
  await save(at("state"), { id: 1, name: "é" });
  console.log("new", mode("state"), text("state"));
  await save(at("state"), { id: 2, name: "b" });
  console.log("existing", mode("state"), text("state"));
  await writeFile(at("a"), "6869", "hex");
  await appendFile(at("a"), "IQ==", { encoding: "base64" });
  await appendFile(at("a"), "é", "latin1");
  console.log("encodings", readFileSync(at("a")).toString("hex"));
  await writeFile(at("b"), new Uint8Array([1, 2]), { mode: 0o640 });
  await appendFile(at("b"), Buffer.from([3]));
  console.log("bytes", mode("b"), readFileSync(at("b")).toString("hex"));
  await appendFile(at("c"), "first");
  await appendFile(at("c"), "-second");
  await writeFile(at("c"), "-third", { flag: "a" });
  console.log("append", text("c"));
  const options = { mode: 0o600, flag: "wx" };
  await writeFile(at("d"), "once", options);
  try {
    await writeFile(at("d"), "twice", options);
  } catch (e) {
    fail("wx", e);
  }
  console.log("kept", mode("d"), text("d"));
  await appendFile(at("none/x"), "y").catch((e: unknown) => fail("enoent", e));
  const order: string[] = [];
  const pending = writeFile(at("e"), "z", { flag: "w" }).then(() => order.push("written"));
  order.push("sync");
  await pending;
  console.log(order.join(","));
  rmSync(dir, { recursive: true, force: true });
}
void main();
