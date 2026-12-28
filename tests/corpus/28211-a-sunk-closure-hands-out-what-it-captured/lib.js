// An untyped module: each maker hands the callback a plain object and a closure that only the callback calls, so no closure is made and a
// flat copy of its function runs with the captures as parameters. Every closure answers a dynamic value, which is what lets the site sink.
const kept = [];

export function held() {
  return kept;
}

function field(i) {
  return {
    type: "T" + (i % 3),
    length: i,
    text: function () {
      return "text " + i;
    },
  };
}

// A counted string, read into the answer and stored in the caller's array.
export function strings(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const label = "label " + n + " of " + i;
    const next = () => {
      trace.push(label);
      return JSON.parse(JSON.stringify([label, label.length]));
    };
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    out.push(label);
  }
  return out;
}

// A record, stored in a module array that outlives the loop.
export function records(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const rec = { id: i, tag: "rec " + n + "/" + i };
    const next = () => {
      kept.push(rec);
      trace.push(rec.tag);
      return JSON.parse(JSON.stringify(rec));
    };
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    out.push(rec.tag);
  }
  return out;
}

// A dynamic value handed out as it is, beside the loop counter.
export function values(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const value = JSON.parse('{"v":"value ' + i + " of " + n + '"}');
    const next = () => {
      trace.push("counter " + i);
      return value;
    };
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    out.push(value.v);
  }
  return out;
}

// Throws from inside the flat copy, with the captures live.
export function throwing(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const why = "thrown at " + i + " of " + n;
    const value = JSON.parse('["held over the throw ' + i + '"]');
    const next = () => {
      trace.push(why);
      if (i % 3 === 1) throw new RangeError(why);
      return value;
    };
    try {
      out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    } catch (e) {
      out.push(e.name + " " + e.message);
    }
    out.push(why + " " + value[0]);
  }
  return out;
}
