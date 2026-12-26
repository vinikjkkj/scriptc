// import() of a package that is not installed: the program builds, the call rejects with Node's ERR_MODULE_NOT_FOUND, and the
// caller's fallback runs. The specifier is a named constant, the optional-dependency shape.
const OPTIONAL = "scriptc-row-27200-not-installed";
const SCOPED = "@scriptc-row/not-installed-27200";

async function load(name: string): Promise<void> {
  try {
    await import(OPTIONAL);
    console.log("loaded", name);
  } catch (e) {
    const x = e as NodeJS.ErrnoException;
    console.log(x.name, x.code, x.message.split(" imported from ")[0]);
  }
}

async function scoped(): Promise<string> {
  try {
    await import(SCOPED);
    return "loaded";
  } catch (e) {
    const x = e as NodeJS.ErrnoException;
    return x.code === "ERR_MODULE_NOT_FOUND" && x.message.includes("27200") ? "fallback" : "other " + x.code;
  }
}

async function main(): Promise<void> {
  await load("one");
  console.log(await scoped());
  console.log(await import(OPTIONAL).then(() => "then", (e: unknown) => (e instanceof Error ? "rejected" : "not an error")));
}

void main();
console.log("entry body done");
