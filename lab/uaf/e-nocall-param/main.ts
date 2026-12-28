interface Field { type: string; length: number; text: () => string; }
type Cast = (field: Field, next: () => unknown) => unknown;
import { run } from "./lib.js";
const only: Cast = (field, next) => (field.type === "BLOB" ? field.text() : next());
const plain: any = only;
console.log(run(plain, 9).join(" "));
