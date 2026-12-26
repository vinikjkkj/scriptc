export const KIND = Symbol("kind");
export class Base {
  [KIND]: string = "base";
  who(): string { return this[KIND]; }
}
