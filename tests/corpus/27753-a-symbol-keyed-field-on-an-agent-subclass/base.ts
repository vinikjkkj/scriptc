import * as http from "node:http";

const INTERNAL = Symbol("AgentBaseInternalState");

interface InternalState {
  defaultPort?: number;
  label?: string;
}

export abstract class Agent extends http.Agent {
  private [INTERNAL]: InternalState;
  keepAlive!: boolean;

  constructor(opts?: http.AgentOptions) {
    super(opts);
    this[INTERNAL] = {};
  }

  abstract kind(): string;

  get label(): string {
    return this[INTERNAL].label ?? "none";
  }

  set label(v: string) {
    if (this[INTERNAL]) this[INTERNAL].label = v;
  }
}
