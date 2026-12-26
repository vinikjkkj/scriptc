// A callback that an untyped caller invokes reads only some members of its
// record parameter, and hands the whole value on along one path.
interface Field {
  type: string;
  length: number;
  db: string;
  ext: string | undefined;
  flag: boolean;
  string: () => string | null;
  buffer: () => Uint8Array | null;
}
type Next = () => unknown;
type Cast = (field: Field, next: Next) => unknown;
interface Options {
  typeCast?: Cast;
}

function wrap(options: Options): Options {
  const user = options.typeCast;
  return {
    typeCast: function (field, next) {
      if (field.type === "BLOB" || field.type === "LONG_BLOB") {
        const buf = field.buffer();
        return buf ? new Uint8Array(buf) : null;
      }
      if (typeof user === "function") {
        return user(field, next);
      }
      return next();
    },
  };
}

function make(type: string, extra: any): any {
  const bytes = new Uint8Array([1, 2, 3]);
  const field: any = {
    type: type,
    length: 3,
    db: "d",
    ext: undefined,
    flag: true,
    string: () => "s",
    buffer: () => bytes,
  };
  for (const k of Object.keys(extra)) field[k] = extra[k];
  return field;
}

function run(label: string, cast: any, field: any): void {
  try {
    console.log(label, String(cast(field, () => "next")));
  } catch (e) {
    console.log(label, "threw", (e as Error).constructor.name, (e as Error).message);
  }
}

const plain: any = wrap({}).typeCast;
const withUser: any = wrap({
  typeCast: (field, next) =>
    field.db + ":" + field.length + ":" + String(field.ext) + ":" + String(field.flag) + ":" + field.string() + ":" + String(next()),
}).typeCast;

for (let i = 0; i < 3; i++) {
  run("next", plain, make("LONG", {}));
  run("blob", plain, make("BLOB", {}));
  run("user", withUser, make("LONG", {}));
}
run("ext", withUser, make("LONG", { ext: "x", extra: 1 }));
const gb = make("BLOB", {});
let blobGets = 0;
Object.defineProperty(gb, "type", { get: () => (++blobGets === 1 ? "BLOB" : "LONG"), enumerable: true });
run("getterBlob", plain, gb);
console.log("getter runs", blobGets);

// A statically typed call keeps the record body.
const typed: Field = { type: "BLOB", length: 0, db: "", ext: undefined, flag: false, string: () => null, buffer: () => new Uint8Array([9]) };
console.log("typed", String(wrap({}).typeCast!(typed, () => 1)));
