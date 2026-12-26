// JSON.stringify of an Error subclass instance held as `unknown` (a logger, an HTTP reply) writes its own enumerable
// properties as Node does, a declared `name` or `message` field in its declaration place.
class E1 extends Error { code = "E1"; status = 400; }
class E2 extends Error { constructor(m: string) { super(m); this.name = "E2"; } }
class E3 extends Error { override name = "E3"; detail?: string; inner = { a: [1] }; }
class E4 extends Error {}
class E5 extends E1 { override name = "E5"; more = true; }
class E6 extends Error { a = 1; override name = "E6"; b = 2; }
class E7 extends E6 { c = 3; override message = "seven"; }
class E8 extends Error { readonly k = 1; status: number; constructor(status: number) { super("s"); this.status = status; } }
class E9 extends E8 { override name = "E9"; z = 0; }
class T extends Error { secret = 1; toJSON(): object { return { m: this.message, n: this.name }; } }
const list: unknown[] = [new E1("m1"), new E2("m2"), new E3("m3"), new E4("m4"), new E5("m5"), new E6("m6"), new E7("m7"), new E8(5), new E9(6), new T("t")];
for (const e of list) console.log(Object.keys(e as object).join(), JSON.stringify(e));
console.log(JSON.stringify(list));
console.log(JSON.stringify({ err: list[0], t: list[9] }, null, 2));
const x = new E1("x");
const xu: unknown = x;
console.log(JSON.stringify(xu), JSON.stringify({ xu }), JSON.stringify([xu]));
const c: unknown = new E1("c", { cause: new E2("inner") });
console.log(JSON.stringify(c));
const added: any = new E4("z");
added.extra = { deep: list[1] };
console.log(JSON.stringify(added));
