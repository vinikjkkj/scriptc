// `for await` over typed values that are not async generators: an array of promises
const later = (v: number): Promise<number> => new Promise((r) => setTimeout(() => r(v), 5));
async function overPromises(src: readonly Promise<number>[]): Promise<number> {
  let n = 0;
  for await (const v of src) n += v;
  return n;
}
async function main(): Promise<void> {
  console.log(await overPromises([later(1), later(2)]));
}
void main();
