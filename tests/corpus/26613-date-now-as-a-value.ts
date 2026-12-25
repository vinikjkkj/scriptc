// `Date.now` read as a value: stored as the default of an injectable clock, passed around, called later.
class Clock {
  private readonly now: () => number;
  constructor(now?: () => number) {
    this.now = now ?? Date.now;
  }
  recent(): boolean {
    return this.now() > 1_600_000_000_000;
  }
}

function elapsed(clock: () => number): boolean {
  const start = clock();
  return clock() - start >= 0;
}

const read = Date.now;
console.log(new Clock().recent(), new Clock(() => 1).recent());
console.log(elapsed(Date.now), elapsed(read), read === Date.now, typeof read);
console.log(read.name, Date.now.name, read);
console.log([Date.now].map((f) => f() > 0));
