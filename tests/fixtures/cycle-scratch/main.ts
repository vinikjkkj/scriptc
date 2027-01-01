// One pass over a large structure, then many small ones: the collector's work buffers must not stay at the large size.
type Node = { id: number; peers: Node[] };

function large(n: number): number {
  const hub: Node = { id: 0, peers: [] };
  for (let i = 1; i <= n; i++) hub.peers.push({ id: i, peers: [hub] });
  return hub.peers.length;
}

function small(n: number): number {
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a: Node = { id: i, peers: [] };
    const b: Node = { id: i + 1, peers: [a] };
    a.peers.push(b);
    sum += b.peers.length;
  }
  return sum;
}

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

async function main(): Promise<void> {
  console.log(large(100_000));
  await pause();
  console.error("[mark small]");
  let total = 0;
  for (let turn = 0; turn < 200; turn++) {
    total += small(100);
    await pause();
  }
  console.log(total);
}

void main();
