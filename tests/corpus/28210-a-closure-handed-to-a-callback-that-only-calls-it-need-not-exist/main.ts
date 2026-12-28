// `const next = () => ...; cast({...}, next)` where the callback only calls `next`: no closure has to be made (ir/sink-closure.ts).
// Every shape that needs the closure as a value, and every callback that could not run twice, keeps it. The output is the same either way.
import { plain, bothArms, written, writtenByItself, alsoKept, twoHands, captured, withParameter, makesAClosure, promised, inline, thrownSkipped, thrownTaken } from "./lib.js";

interface Field {
  type: string;
  length: number;
  text: () => string;
}
type Next = () => unknown;
type Cast = (field: Field, next: Next) => unknown;

const trace: string[] = [];
const kept: Next[] = [];

// Calls it, or calls a member of the field first and never reaches it.
const only: Cast = (field, next) => {
  if (field.type === "BLOB") return "blob " + field.text();
  return next();
};
// Calls it twice.
const twice: Cast = (field, next) => {
  if (field.type === "BLOB") return "blob";
  return String(next()) + "+" + String(next());
};
// Keeps it for later on some calls: the closure is made then, and runs after the loop.
const later: Cast = (field, next) => {
  if (field.type === "T1") {
    kept.push(next);
    return "kept " + String(field.length);
  }
  return next();
};
// Has an effect and then wants the closure: it could not be run again from the start.
const effectThenKeep: Cast = (field, next) => {
  trace.push("effect " + String(field.length));
  if (field.type === "T1") {
    kept.push(next);
    return "kept";
  }
  return next();
};
// Calls it and then wants it.
const callThenKeep: Cast = (field, next) => {
  const first = next();
  if (field.type === "T1") kept.push(next);
  return first;
};
// Re-enters the same site from inside the call.
let depth = 0;
const again: Cast = (field, next) => {
  if (depth < 2 && field.length === 1) {
    depth += 1;
    const inner = plain(trace, again, 3).join(",");
    depth -= 1;
    return inner + "/" + String(next());
  }
  return next();
};

const casts: [string, Cast][] = [["only", only], ["twice", twice], ["later", later], ["effectThenKeep", effectThenKeep], ["callThenKeep", callThenKeep], ["again", again]];
const makers: [string, (trace: string[], cast: any, n: number) => unknown[]][] = [["plain", plain], ["bothArms", bothArms], ["written", written], ["writtenByItself", writtenByItself], ["alsoKept", alsoKept], ["twoHands", twoHands], ["captured", captured], ["withParameter", withParameter], ["makesAClosure", makesAClosure], ["promised", promised], ["inline", inline], ["thrownSkipped", thrownSkipped], ["thrownTaken", thrownTaken]];

const run = (f: Next): string => {
  try {
    return String(f());
  } catch (e) {
    return (e as Error).message;
  }
};

for (const [maker, make] of makers) {
  for (const [name, cast] of casts) {
    if (name === "again" && maker !== "plain") continue;
    trace.length = 0;
    kept.length = 0;
    try {
      console.log(maker, name, make(trace, cast, 9).join(" "));
    } catch (e) {
      console.log(maker, name, (e as Error).message);
    }
    console.log("  kept", kept.map(run).join(" "));
    console.log("  trace", trace.join(";"));
  }
}
