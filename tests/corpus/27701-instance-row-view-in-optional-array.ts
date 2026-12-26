/* eslint-disable @typescript-eslint/no-explicit-any */
// A checked cast to `T[] | undefined` or `T | null` takes a class instance as a view, as the cast to `T` does: nothing
// is read at the cast, and each getter runs at the read of its member.
class Column {
  columnType = 3;
  flags = 0;
  get name(): string {
    console.log("decode name");
    return "id";
  }
}
interface Field {
  name: string;
  columnType?: number;
  flags: number;
  absent?: string;
}
const kept = [new Column(), new Column()];
function reply(): any {
  return [[1, 2], kept];
}
function one(): any {
  return new Column();
}
async function run(): Promise<any> {
  return reply();
}
async function main(): Promise<void> {
  const [rows, fields] = (await run()) as [number[], Field[] | undefined];
  console.log("cast");
  console.log(rows.length, fields!.length);
  console.log(fields![0]!.columnType, fields![1]!.absent);
  console.log(fields![0]!.name);
  console.log(fields![0]!.name);
  kept[1]!.flags = 7;
  console.log(fields![1]!.flags);
  fields![1]!.flags = 9;
  console.log(kept[1]!.flags);
  const single = one() as Field | null;
  console.log("cast");
  console.log(single!.columnType, single!.name);
  const missing = (await Promise.resolve([[], undefined] as any)) as [number[], Field[] | undefined];
  console.log(missing[0].length, missing[1]);
}
main();
