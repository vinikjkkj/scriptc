export {};
async function canLoadModule(specifier: string): Promise<boolean> {
  try {
    await import(specifier);
    return true;
  } catch {
    return false;
  }
}
async function main(): Promise<void> {
  console.log(await canLoadModule("node:sqlite"));
  await import("node:sqlite");
  console.log("discarded ok");
}
main();
