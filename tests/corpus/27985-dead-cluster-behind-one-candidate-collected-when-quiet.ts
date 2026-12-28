// Many dead nodes that hang from one candidate: the candidate count says nothing about them, the growth of the live nodes since the last pass
// does (tests/harness/idle-collect.test.ts reads the runtime's own count). Output is the same with or without the collection, and under
// --sanitize nothing may leak or be freed twice.
class Hub {
  kids: Kid[] = [];
}

class Kid {
  hub: Hub;
  v: number;
  constructor(hub: Hub, v: number) {
    this.hub = hub;
    this.v = v;
  }
}

function burst(count: number): number {
  const hub = new Hub();
  for (let i = 0; i < count; i++) hub.kids.push(new Kid(hub, i));
  return hub.kids.length + hub.kids[count - 1]!.v;
}

const quiet = (ms: number): Promise<void> => new Promise((done) => setTimeout(() => done(), ms));

async function main(): Promise<void> {
  for (let round = 1; round <= 3; round++) {
    console.log("burst", round, burst(100000 * round));
    await quiet(600);
  }
  console.log("done");
}
void main();
