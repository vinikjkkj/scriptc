// An Error subclass whose `code` is NOT a plain string keeps a slot of its own.
//
// The sibling fixture 3931 routes a subclass's own `code: string` onto ScrError's
// inherited slot, which is what lets one JS property answer through both the
// subclass type and the `Error` view. That slot holds a STRING, the same one fs and
// exec stamp errno names into. A number cannot live there, and `string | undefined`
// (`code?: string`) is not routed either: its own field tells a value of undefined
// apart from an absent property.
//
// The `Error` view still reaches such a field: in a program whose class declares it,
// `(e as NodeJS.ErrnoException).code` reads the instance's field first (rows 28480
// and 28481 print it). Measured 2026-12-30, C and LLVM. The one gap left: a NUMBER
// read through that view throws "expected string | undefined at $, got number",
// because the view's static type cannot hold it (Node answers the number).
//
// Section 3 is therefore not printed, and section 4 pins the subclass reads.

class Numbered extends Error {
  code: number;
  constructor(msg: string, code: number) {
    super(msg);
    this.name = "Numbered";
    this.code = code;
  }
}

class Boolish extends Error {
  readonly code = true;
  constructor(msg: string) {
    super(msg);
    this.name = "Boolish";
  }
}

const n = new Numbered("mongo said no", 20);
const b = new Boolish("flagged");

// 1. Through the SUBCLASS type: its own slot, and Node agrees.
console.log("A n.code=" + n.code + " typeof=" + typeof n.code);
console.log("A b.code=" + b.code + " typeof=" + typeof b.code);

// 2. Everything that does NOT go through the code slot is unaffected: the
//    name/message prefix is shared with the string case, and toString has
//    no bracket to draw because the code is not a string at all.
console.log("B n name=" + n.name + " message=" + n.message);
console.log("B n str=" + String(n));
console.log("B b str=" + String(b));

function viaError(tag: string, e: Error): void {
  console.log(tag + " view name=" + e.name + " message=" + e.message);
}
viaError("B n", n);
viaError("B b", b);

// 3. NOT printed: `(n as NodeJS.ErrnoException).code` on a number throws here (see the header).

// Writes still land in the own slot and read back through it.
n.code = 303;
console.log("C n.code=" + n.code);

// A subclass of the number-coded class inherits that own slot, not the
// routed one, so the whole chain stays consistent with itself.
class DeeperNumbered extends Numbered {
  constructor(msg: string) {
    super(msg, 42);
    this.name = "DeeperNumbered";
  }
}
const d = new DeeperNumbered("deep");
console.log("D d.code=" + d.code + " name=" + d.name + " str=" + String(d));

// 4. `code?: string`: its own slot, correct through the subclass type.
class OptSet extends Error {
  code?: string;
  constructor(msg: string) {
    super(msg);
    this.name = "OptSet";
    this.code = "E_OPT";
  }
}
class OptUnset extends Error {
  code?: string;
  constructor(msg: string) {
    super(msg);
    this.name = "OptUnset";
  }
}
const os1 = new OptSet("set");
const os2 = new OptUnset("unset");
console.log("E set.code=" + os1.code + " str=" + String(os1));
console.log("E unset.code=" + os2.code + " str=" + String(os2));
viaError("E set", os1);
viaError("E unset", os2);
