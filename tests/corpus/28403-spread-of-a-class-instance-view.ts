// A spread of a class instance seen through a record type: the record holds nothing of the instance until it is asked, the spread asks.
interface Row { text?: string | null; num?: number | null; sub?: { a: number } | null }

class Box {
  text: string | null = "hi";
  num: number | null = 2;
  sub: { a: number } | null = { a: 1 };
}

const held: any = new Box();
const view: Row = held;
const more = { ...view, extra: 1 };
console.log("more", JSON.stringify(more), Object.keys(more).join("|"));
const open: { [k: string]: unknown } = { ...view, other: 1 };
console.log("open", open.text, open.num, JSON.stringify(open.sub), open.other, Object.keys(open).sort().join("|"));
held.num = 3;
const again = { ...view, extra: 2 };
console.log("again", JSON.stringify(again), view.num, view.text);
