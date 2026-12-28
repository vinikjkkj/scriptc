// Dead nodes that few candidates hold, alive when the passes between turns last looked and dead afterwards: 300 candidates over 300,000 nodes
// beside 200,000 live ones, so the candidate count asks for nothing. The growth of the live nodes since the last quiet pass does, some seconds
// into the silence (tests/harness/idle-collect.test.ts reads the runtime's own reason). Output is the same with or without the collection, and
// under --sanitize nothing may leak or be freed twice.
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

function build(hubs: number, kids: number): Hub[] {
  const out: Hub[] = [];
  for (let h = 0; h < hubs; h++) {
    const hub = new Hub();
    for (let i = 0; i < kids; i++) hub.kids.push(new Kid(hub, i));
    out.push(hub);
  }
  return out;
}

function sum(hubs: Hub[]): number {
  let t = 0;
  for (const hub of hubs) t = (t + hub.kids.length + hub.kids[hub.kids.length - 1]!.v) % 1000003;
  return t;
}

const turn = (): Promise<void> => new Promise((done) => setImmediate(() => done()));
const quiet = (ms: number): Promise<void> => new Promise((done) => setTimeout(() => done(), ms));

let doomed: Hub[] = [];

async function main(): Promise<void> {
  const live = build(200, 1000);
  // Building the live nodes leaves candidates of its own, and the first burst inherits a pace they set: one unreported round settles both, and
  // the three after it start alike.
  for (let round = 0; round <= 3; round++) {
    doomed = build(300, 1000);
    await turn();
    await turn();
    if (round > 0) console.log("built", round, sum(doomed));
    doomed = [];
    await quiet(8000);
    if (round > 0) console.log("quiet", round, sum(live));
  }
}
void main();
