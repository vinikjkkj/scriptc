// The shape agent-base declares for connect(): a stream, another agent, or a promise of either. The socket that comes
// back is the very one handed out, and a promise of an agent beside a bare agent is awaited like any promise.
import * as http from "node:http";
import * as net from "node:net";
import { Duplex, PassThrough } from "node:stream";

type Answer = Duplex | http.Agent;

class Delegate extends http.Agent {
  currentSocket?: Duplex;
  made: unknown;
  connect(n: number): Promise<Answer> | Answer {
    if (n === 0) return new http.Agent();
    const socket = n === 3 ? new PassThrough() : new net.Socket();
    this.made = socket;
    return n === 2 ? Promise.resolve(socket) : socket;
  }
  async run(n: number): Promise<string> {
    const answer = await this.connect(n);
    if (answer instanceof http.Agent) return "agent";
    this.currentSocket = answer;
    const held: unknown = this.currentSocket;
    return `stream ${held === this.made} ${answer instanceof net.Socket} ${answer instanceof Duplex}`;
  }
}

const agent = new http.Agent();
function pick(later: boolean): Promise<http.Agent> | http.Agent {
  return later ? Promise.resolve(agent) : agent;
}

async function main(): Promise<void> {
  const delegate = new Delegate();
  for (let n = 0; n < 4; n++) console.log(await delegate.run(n));
  console.log((await pick(true)) === agent, (await pick(false)) === agent);
}
void main();
