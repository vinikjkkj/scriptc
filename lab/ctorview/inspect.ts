interface Msg { text?: string | null; num?: number | null; sub?: { a: number } | null }
const Message: any = function (this: any) {};
Message.prototype.text = null;
Message.prototype.num = null;
Message.prototype.sub = null;
function make(text = "hi"): any { const m: any = new Message(); m.text = text; m.num = 3; m.sub = { a: 1 }; return m; }
const v: Msg = make();
console.log(v);
console.log([v], { a: v });
console.log(String(v), `${v}`);
console.log(JSON.stringify(v, null, 2));
console.log(JSON.stringify(v, ["text"]), JSON.stringify(v, (_k, x) => x));
console.log("%o", v);
