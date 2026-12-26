export function twice(this: Box): number {
  return this.n * 2;
}
export class Box {
  n = 4;
}
