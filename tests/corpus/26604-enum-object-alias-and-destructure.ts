// @transform-types
// A nested enum object under another name (`const CODES = ns.E`) and names destructured from it.
namespace api {
  export enum Kind {
    NONE = 0,
    SCHEDULED = 2,
    OK = 5,
  }
}

enum Local {
  Low = 1,
  High = 2,
  Name = "n",
}

const CODES = api.Kind;
const L = Local;
const { SCHEDULED, OK: fine } = api.Kind;

interface Out {
  code: number;
  kind: number;
}

function read(): Out {
  const { NONE } = api.Kind;
  const inner = Local as typeof Local;
  const { High } = Local;
  console.log(NONE, inner.Low, inner["Name"], High, L[1]);
  return { code: CODES.OK, kind: SCHEDULED };
}

console.log(read(), CODES.NONE, CODES["SCHEDULED"], fine, L.Low + 1);
const table: Record<number, string> = { [CODES.OK]: "ok" };
console.log(table[fine]);
