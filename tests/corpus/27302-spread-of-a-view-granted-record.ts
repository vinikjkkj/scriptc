// A checked cast anywhere gives the record's shape the view grant; a spread of a plain struct of that shape must still copy like Node, and so must a spread of a view.
interface Inner { readonly a: number; readonly b: string }
interface Rec { readonly id: string; readonly n: number; readonly inner: Inner; readonly opt?: string; readonly opt2?: number | undefined }

const show = (tag: string, r: Rec): void => {
  console.log(tag, Object.keys(r).join(","), JSON.stringify(r), "opt" in r, "opt2" in r, r.opt, r.opt2);
};
function bump(r: Rec): Rec { return { ...r, n: r.n + 1 }; }
function set(r: Rec): Rec { return { ...r, opt: "set" }; }
function unset(r: Rec): Rec { return { ...r, opt: undefined }; }
function merge(r: Rec, s: Rec): Rec { return { ...r, ...s, n: 9 }; }
function between(r: Rec, s: Rec): Rec { return { ...r, opt: "mid", ...s }; }
function copy(r: Rec): Rec { return { ...r }; }
function nested(r: Rec): Rec { return { ...r, inner: { a: r.inner.a + 1, b: r.inner.b } }; }

const inner: Inner = { a: 1, b: "x" };
const plain: Rec[] = [{ id: "a", n: 1, inner }, { id: "b", n: 2, inner, opt: undefined, opt2: undefined }, { id: "c", n: 3, inner, opt: "o", opt2: 5 }];
// declared member order and no extra key: these two arrive through the cast, so they are views at run time
const cast: Rec[] = [JSON.parse('{"id":"j","n":4,"inner":{"a":2,"b":"q"},"opt":"p"}') as Rec, JSON.parse('{"id":"k","n":5,"inner":{"a":3,"b":"w"},"opt":"z","opt2":8}') as Rec];
const all: Rec[] = [...plain, ...cast];

for (const [i, r] of all.entries()) {
  show("bump" + i, bump(r));
  show("set" + i, set(r));
  show("unset" + i, unset(r));
  show("copy" + i, copy(r));
  show("nested" + i, nested(r));
  show("twice" + i, bump(bump(r)));
  for (const [j, s] of all.entries()) {
    show("merge" + i + j, merge(r, s));
    show("between" + i + j, between(r, s));
  }
  show("source" + i, r);
}

// a view with a key its declared type lacks, in another order: the copy keeps both, whichever spread of the literal is the view
interface Pair { readonly id: string; readonly n: number }
const shown = (tag: string, p: Pair): void => { console.log(tag, Object.keys(p).join(","), JSON.stringify(p)); };
function seven(p: Pair): Pair { return { ...p, n: 7 }; }
function both(p: Pair, q: Pair): Pair { return { ...p, ...q }; }
const own: Pair = { id: "own", n: 1 };
const loose = JSON.parse('{"zz":1,"n":4,"id":"j"}') as Pair;
shown("src", loose);
shown("seven", seven(loose));
shown("seven twice", seven(seven(loose)));
shown("plain", seven(own));
shown("plain then view", both(own, loose));
shown("view then plain", both(loose, own));
shown("plain both", both(own, seven(own)));

// a plain struct that lacks a member the literal writes: the key is appended after the ones it has, not placed where the type declares it
interface Sparse { readonly a?: string | null; readonly b?: number; readonly c?: number }
const listed = (tag: string, r: Sparse): void => { console.log(tag, Object.keys(r).join(","), JSON.stringify(r)); };
function write(m: Sparse, v: number | undefined): Sparse { return { ...m, b: v }; }
const sparse: Sparse[] = [{}, { a: "q" }, { a: null, c: 3 }, { c: 4 }, { b: undefined, c: 1 }, { a: "f", b: 2, c: 3 }];
sparse.push(JSON.parse('{"c":9,"a":"v"}') as Sparse);
for (const m of sparse) {
  listed("write", write(m, 1));
  listed("write undefined", write(m, undefined));
  listed("write twice", write(write(m, 2), 3));
}

// a source of a narrower shape than the literal
interface Snap { readonly id: string; readonly name?: string; readonly n: number }
interface Kept extends Snap { readonly expires: number }
const seen = (tag: string, r: Snap): void => { console.log(tag, Object.keys(r).join(","), JSON.stringify(r)); };
function keep(s: Snap): Kept { return { ...s, expires: 7 }; }
const snaps: Snap[] = [{ id: "a", n: 1 }, { id: "b", name: "nm", n: 2 }, { id: "c", name: undefined, n: 3 }];
snaps.push(JSON.parse('{"zz":1,"n":4,"id":"j"}') as Snap);
for (const s of snaps) {
  seen("keep", keep(s));
  seen("keep twice", keep(keep(s)));
}
