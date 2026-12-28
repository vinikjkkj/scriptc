// An untyped module: every function hands the callback a plain object, from an arm that some passes of the loop skip.
function field(i) {
  return {
    type: i % 5 === 4 ? "BLOB" : "T" + (i % 3),
    length: i,
    text: function () {
      return "text " + i;
    },
  };
}

export function onlyTernary(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    out.push(i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "odd");
  }
  out.push(typeof cast, last);
  return out;
}

export function ternaryElse(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    out.push(i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : next());
  }
  out.push(typeof cast, last);
  return out;
}

export function elseArm(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    out.push(i % 3 === 0 ? "third" : cast({ type: f.type, length: f.length, text: f.text }, next));
  }
  out.push(typeof cast, last);
  return out;
}

export function nested(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    out.push(i % 2 === 0 ? (i % 4 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "two") : i % 3 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "odd");
  }
  out.push(typeof cast, last);
  return out;
}

export function andArm(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    const got = i % 2 === 0 && cast({ type: f.type, length: f.length, text: f.text }, next);
    out.push(got);
  }
  out.push(typeof cast, last);
  return out;
}

export function orArm(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    const got = (i % 2 === 0 ? "" : "kept") || cast({ type: f.type, length: f.length, text: f.text }, next);
    out.push(got);
  }
  out.push(typeof cast, last);
  return out;
}

export function nullishArm(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    const got = JSON.parse(i % 2 === 0 ? "null" : JSON.stringify("kept")) ?? cast({ type: f.type, length: f.length, text: f.text }, next);
    out.push(got);
  }
  out.push(typeof cast, last);
  return out;
}

export function optionalCall(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    const maybe = i % 2 === 0 ? cast : undefined;
    out.push(maybe?.({ type: f.type, length: f.length, text: f.text }, next));
  }
  out.push(typeof cast, last);
  return out;
}

export function optionalReceiver(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    const holder = i % 2 === 0 ? { cast } : null;
    out.push(holder?.cast({ type: f.type, length: f.length, text: f.text }, next));
  }
  out.push(typeof cast, last);
  return out;
}

export function switchCase(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    switch (i % 3) {
      case 0:
        out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
        break;
      case 1:
        out.push("one");
        break;
      default:
        out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    }
  }
  out.push(typeof cast, last);
  return out;
}

export function ifArm(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    if (i % 2 === 0) out.push(cast({ type: f.type, length: f.length, text: f.text }, next));
    else out.push(next());
  }
  out.push(typeof cast, last);
  return out;
}

export function stored(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    let value = "none";
    value = i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : value;
    out.push(value);
  }
  out.push(typeof cast, last);
  return out;
}

export function assignedOutside(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    if (i % 2 === 0) last = i % 4 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : last;
    out.push(last);
  }
  out.push(typeof cast, last);
  return out;
}

export function brokenOut(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    for (let j = 0; j < 4; j++) {
      if (j === 3) break;
      if (j === 1) continue;
      out.push((i + j) % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "j" + j);
    }
  }
  out.push(typeof cast, last);
  return out;
}

export function returned(cast, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    const pick = () => (i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "odd");
    out.push(pick());
  }
  return out;
}

export function whileCondition(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    let spins = 0;
    while (spins < i % 3 && cast({ type: f.type, length: f.length, text: f.text }, next) !== "never") spins++;
    out.push(spins);
  }
  out.push(typeof cast, last);
  return out;
}

export function thrown(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    try {
      out.push(i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "odd");
      if (i % 4 === 2) throw new Error("x" + i);
      out.push(i % 3 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "not third");
    } catch (e) {
      out.push(e.message);
    }
  }
  out.push(typeof cast, last);
  return out;
}

export function continued(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    if (i % 5 === 1) continue;
    out.push(i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "odd");
    if (i % 5 === 2) continue;
    out.push("tail");
  }
  out.push(typeof cast, last);
  return out;
}

function refuse(i) {
  if (i % 4 === 3) throw new Error("e" + i);
  return "odd";
}

export function thrownSkipped(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    try {
      out.push(i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : "odd");
      if (i % 4 === 3) throw new Error("y" + i);
      out.push("after");
    } catch (e) {
      out.push(e.message);
    }
  }
  out.push(typeof cast, last);
  return out;
}

export function elseThrows(cast, n) {
  const out = [];
  let last = "start";
  for (let i = 0; i < n; i++) {
    const f = field(i);
    const next = () => "v" + i + f.type;
    try {
      out.push(i % 2 === 0 ? cast({ type: f.type, length: f.length, text: f.text }, next) : refuse(i));
    } catch (e) {
      out.push(e.message);
    }
  }
  out.push(typeof cast, last);
  return out;
}
