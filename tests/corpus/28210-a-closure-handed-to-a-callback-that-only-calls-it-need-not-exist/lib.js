// An untyped module: every function hands the callback a plain object and a closure.
function field(i) {
  return {
    type: i % 5 === 4 ? "BLOB" : "T" + (i % 3),
    length: i,
    text: function () {
      return "text " + i;
    },
  };
}

export function plain(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => {
      trace.push("next " + i);
      if (i === 7) throw new RangeError("seven");
      return "v" + i + f.type;
    };
    try {
      out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    } catch (e) {
      out.push(e.name + " " + e.message);
    }
  }
  return out;
}

export function bothArms(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "both " + i + " " + n;
    out.push(i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : next());
  }
  return out;
}

export function written(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    let seen = 0;
    const next = () => "w" + seen;
    seen = i;
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    seen += 100;
  }
  return out;
}

export function writtenByItself(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    let count = 0;
    const next = () => {
      count += 1;
      return "c" + i + ":" + count;
    };
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    out.push(count);
  }
  return out;
}

export function alsoKept(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "k" + i;
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    trace.push(typeof next);
    out.push(next());
  }
  return out;
}

export function twoHands(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "t" + i;
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
  }
  return out;
}

export function captured(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "d" + i;
    const later = () => next();
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    out.push(later());
  }
  return out;
}

export function withParameter(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = (extra) => "p" + i + String(extra);
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
  }
  return out;
}

export function makesAClosure(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => [1, 2].map((x) => x + i).join("|");
    out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
  }
  return out;
}

export function promised(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = async () => "a" + i;
    const got = cast({ type: f.type, length: f.length, text: f.text }, next);
    out.push(typeof got === "string" ? got : typeof got);
  }
  return out;
}

export function inline(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    out.push(cast({ type: f.type, length: f.length, text: f.text }, () => "in " + i + f.type));
  }
  return out;
}

// Throws on passes that skip the callback, and right after passes that ran it: the temporaries of the site are gone by then.

export function thrownSkipped(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "t" + i + f.type;
    try {
      out.push(i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "odd");
      if (i % 4 === 3) throw new Error("skipped " + i);
      out.push("after");
    } catch (e) {
      out.push(e.message);
    }
  }
  return out;
}

export function thrownTaken(trace, cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "t" + i + f.type;
    try {
      out.push(i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "odd");
      if (i % 4 === 2) throw new Error("taken " + i);
      out.push("after");
    } catch (e) {
      out.push(e.message);
    }
  }
  return out;
}
