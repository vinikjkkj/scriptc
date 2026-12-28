// A callback site in a conditional arm declares its temporaries only when the arm runs; the block that owns them must not release them
// again on a pass that skipped it.
import { onlyTernary, ternaryElse, elseArm, nested, andArm, orArm, nullishArm, optionalCall, optionalReceiver, switchCase, ifArm, stored, assignedOutside, brokenOut, returned, whileCondition, thrown, continued, thrownSkipped, elseThrows } from "./lib.js";

interface Field {
  type: string;
  length: number;
  text: () => string;
}
type Cast = (field: Field, next: () => unknown) => unknown;

const only: Cast = (field, next) => (field.type === "BLOB" ? "blob " + field.text() : next());
const kept: unknown[] = [];
const keeping: Cast = (field, next) => {
  if (field.type === "T1") {
    kept.push(next);
    return "kept " + String(field.length);
  }
  return next();
};

// Throws from inside the call, so that the arm is left by unwinding.
const throwing: Cast = (field, next) => {
  if (field.length % 6 === 2) throw new Error("callee " + String(field.length));
  return next();
};

const makers: [string, (cast: any, n: number) => unknown[]][] = [["onlyTernary", onlyTernary], ["ternaryElse", ternaryElse], ["elseArm", elseArm], ["nested", nested], ["andArm", andArm], ["orArm", orArm], ["nullishArm", nullishArm], ["optionalCall", optionalCall], ["optionalReceiver", optionalReceiver], ["switchCase", switchCase], ["ifArm", ifArm], ["stored", stored], ["assignedOutside", assignedOutside], ["brokenOut", brokenOut], ["returned", returned], ["whileCondition", whileCondition], ["thrown", thrown], ["continued", continued], ["thrownSkipped", thrownSkipped], ["elseThrows", elseThrows]];
for (const [maker, make] of makers) {
  for (const cast of [only, keeping, throwing]) {
    try {
      console.log(maker, make(cast, 23).join(" "));
    } catch (e) {
      console.log(maker, (e as Error).message);
    }
    console.log("  kept", kept.map((f) => String((f as () => unknown)())).join(" "));
    kept.length = 0;
  }
}
