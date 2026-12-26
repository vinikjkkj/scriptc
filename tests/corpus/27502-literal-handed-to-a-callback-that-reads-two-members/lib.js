// An untyped module: the literal it hands to the callback is a plain object.
function column(trace, name) {
  return {
    get name() {
      trace.push("name " + name);
      return name;
    },
    get table() {
      trace.push("table " + name);
      if (name === "bad") throw new RangeError("no table");
      return "t";
    },
  };
}

export function row(trace, cast, types) {
  const out = [];
  for (let i = 0; i < types.length; i++) {
    const col = column(trace, i === 9 ? "bad" : "c" + i);
    const type = types[i];
    const next = () => "next " + i;
    out.push(
      cast(
        {
          type: type,
          length: i,
          name: col.name,
          table: col.table,
          text: function () {
            return "text " + i;
          },
          buffer: function () {
            return i % 2 === 0 ? "bytes " + i : null;
          },
        },
        next,
      ),
    );
  }
  return out;
}

