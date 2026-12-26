import { describe, width } from "./common";

console.log("address evaluated");

export class Address {
  bits: number;
  constructor(bits: number) {
    this.bits = bits;
  }
  text(): string {
    return describe(this) + " " + width(this);
  }
}
