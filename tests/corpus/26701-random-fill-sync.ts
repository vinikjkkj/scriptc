// crypto.randomFillSync fills the caller's buffer in place and answers that same buffer.
import { randomFillSync } from "node:crypto";

function touched(bytes: Uint8Array, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (bytes[i] !== 0) return true;
  return false;
}

const pool = Buffer.alloc(4096);
const answered = randomFillSync(pool, 0, 4096);
console.log(answered === pool, answered.length, touched(pool, 0, 4096));

const tail = new Uint8Array(64);
randomFillSync(tail, 48);
console.log(touched(tail, 0, 48), touched(tail, 48, 64));

const middle = Buffer.alloc(64);
randomFillSync(middle, 16, 16);
console.log(touched(middle, 0, 16), touched(middle, 32, 64), touched(middle, 16, 32));

randomFillSync(Buffer.alloc(0));

function attempt(offset: number, size: number): void {
  try {
    randomFillSync(pool, offset, size);
    console.log("filled", offset, size);
  } catch (error) {
    const e = error as NodeJS.ErrnoException;
    console.log(e.name, e.code, e.message);
  }
}
attempt(-1, 1);
attempt(4097, 0);
attempt(0, -1);
attempt(4000, 100);
