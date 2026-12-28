// An untyped module: `at` and `stop` are dynamic locals, so each loop below gets a copy that holds them as numbers (ir/num-loop.ts). Every
// line it prints has to be what the loop as written prints.
function show(v) {
  return Object.is(v, -0) ? "-0" : typeof v + " " + String(v);
}

// The shape of a packet reader: two arms, the sum at the end of one, a return in the other.
export function walk(start, end, size) {
  const log = [];
  let at = start;
  const stop = end;
  while (stop - at >= 3) {
    if (log.length >= 12) return log;
    const n = size(at);
    if (stop - at >= n) {
      // A closure made in the body, over a local of the body.
      const tag = "at " + log.length;
      log.push([tag].map((t) => t + "/" + tag).join() + " " + show(at) + " of " + show(stop) + " size " + show(n));
      at += n;
    } else {
      log.push("partial at " + show(at) + " size " + show(n));
      return log;
    }
  }
  log.push("end " + show(at));
  return log;
}

// The sum is the last statement of the body, and the condition compares the other way round.
export function drain(start, end, size) {
  const log = [];
  let at = start;
  while (0 < end - at) {
    if (log.length >= 12) return log;
    log.push("in " + show(at));
    at += size(at);
  }
  log.push("out " + show(at));
  return log;
}

// What the function reads after the loop is what the loop left, value and type.
export function after(start, end, size) {
  let at = start;
  let turns = 0;
  while (end - at >= 1) {
    turns += 1;
    if (turns > 8) return ["turns", turns, show(at)];
    at += size(at);
  }
  return [show(at), at === start, at + 1, turns];
}
