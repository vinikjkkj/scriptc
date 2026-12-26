// import() of a specifier no loader takes: a rejection with Node's code and message, which the program's own catch
// handles (zapo's sqlite store probes `bun:sqlite` this way). Nothing is installed, so nothing is refused at build time.
const BUN = "bun:sqlite";
const GONE = "node:nope";
const OTHER = "sqlite:memory";
interface Coded extends Error { code?: string }

async function probe(load: () => Promise<unknown>): Promise<void> {
  try {
    await load();
    console.log("loaded");
  } catch (error) {
    if (error instanceof Error) console.log((error as Coded).code, "|", error.message);
  }
}

async function main(): Promise<void> {
  await probe(async () => await import(BUN));
  await probe(async () => await import(GONE));
  await probe(async () => await import(OTHER));
  let loaded: unknown;
  try {
    loaded = await import(BUN);
  } catch {
    console.log("optional driver absent", loaded === undefined);
  }
}
main().catch((e: unknown) => console.log(String(e)));
