class Numbered extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}
const e: Error = new Numbered("m", 7);
console.log((e as NodeJS.ErrnoException).code);
try {
  throw e;
} catch (err) {
  if (err instanceof Error) console.log((err as NodeJS.ErrnoException).code);
}
