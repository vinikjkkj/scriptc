// A finally callback that throws on the fulfilled path runs once, and its error replaces the value.
let runs = 0;
async function main(): Promise<void> {
  try {
    await Promise.resolve(1).finally(() => {
      runs++;
      throw new Error("from finally");
    });
  } catch (e) {
    console.log((e as Error).message, "runs", runs);
  }
}
void main();
