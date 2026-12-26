/* eslint-disable @typescript-eslint/no-explicit-any */
// The optional-array view through a tuple element, a Map value and a function result; a union with two or more value
// arms still picks its arm by reading the members.
class Column {
  columnType = 3;
  get name(): string {
    console.log("decode name");
    return "id";
  }
}
class Plain {
  kind = "plain";
  width = 4;
}
interface Field {
  name: string;
  columnType?: number;
}
interface Wide {
  kind: string;
  width: number;
}
interface Tall {
  kind: string;
  height: number;
}
function columns(): any {
  return [new Column(), new Column()];
}
function asTuple(): [number, Field[] | undefined] {
  const reply: any = [1, columns()];
  return reply as [number, Field[] | undefined];
}
function asMap(): Map<string, Field[] | undefined> {
  const map = new Map<string, Field[] | undefined>();
  map.set("a", columns() as Field[] | undefined);
  map.set("b", undefined);
  return map;
}
function asResult(): Field[] | null {
  return columns();
}
function plain(): any {
  return new Plain();
}
function twoArms(): Wide | Tall | undefined {
  const value: any = plain();
  return value as Wide | Tall | undefined;
}
console.log("tuple");
const tuple = asTuple();
console.log(tuple[0], tuple[1]!.length, tuple[1]![0]!.columnType);
console.log(tuple[1]![0]!.name);
console.log("map");
const map = asMap();
console.log(map.size, map.get("a")!.length, map.get("b"));
console.log(map.get("a")![1]!.name);
console.log("result");
const result = asResult();
console.log(result!.length, result![0]!.columnType);
console.log(result![1]!.name);
console.log("two arms");
const picked = twoArms();
console.log(picked!.kind, (picked as Wide).width);
