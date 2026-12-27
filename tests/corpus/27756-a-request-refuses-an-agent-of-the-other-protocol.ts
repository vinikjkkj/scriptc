// Node compares the agent's protocol with the request's and throws before anything is dialled: an http.Agent cannot
// serve https.request, nor the other way round, and an agent that answers through its own accessor is asked the same.
import * as http from "node:http";
import * as https from "node:https";

class Answering extends http.Agent {
  answer = "http:";
  get protocol(): string {
    return this.answer;
  }
  set protocol(_v: string) {}
}

function answering(answer: string): http.Agent {
  const agent = new Answering();
  agent.answer = answer;
  return agent;
}

const ways: [string, (done: () => void) => http.ClientRequest][] = [
  ["http.Agent to https.request", (done) => https.request({ host: "127.0.0.1", port: 1, agent: new http.Agent() }, done)],
  ["https.Agent to http.request", (done) => http.request({ host: "127.0.0.1", port: 1, agent: new https.Agent() }, done)],
  ["answers http: to https.request", (done) => https.request({ host: "127.0.0.1", port: 1, agent: answering("http:") }, done)],
  ["answers https: to http.request", (done) => http.request({ host: "127.0.0.1", port: 1, agent: answering("https:") }, done)],
  ["answers http: to https.get", (done) => https.get({ host: "127.0.0.1", port: 1, agent: answering("http:") }, done)],
  ["answers http: to http.request", (done) => http.request({ host: "127.0.0.1", port: 1, agent: answering("http:") }, done)],
  ["answers https: to https.request", (done) => https.request({ host: "127.0.0.1", port: 1, agent: answering("https:") }, done)],
];

let at = 0;
function next(): void {
  const step = ways[at++];
  if (step === undefined) return;
  const [way, dial] = step;
  try {
    const req = dial(() => console.log(way, "response"));
    req.on("error", (e: any) => {
      console.log(way, "error event", e.code);
      next();
    });
    req.end();
  } catch (e: any) {
    console.log(way, "threw", e.name, e.code, e.message);
    next();
  }
}
next();
