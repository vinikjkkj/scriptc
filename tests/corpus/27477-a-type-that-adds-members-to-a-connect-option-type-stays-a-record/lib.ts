import type { ConnectionOptions } from "node:tls";

export interface Opts extends ConnectionOptions {
  db?: number;
  label: string;
}

export type Both = ConnectionOptions & { label: string };

export class Client {
  id: string;
  constructor(id: string) { this.id = id; }
}

export class Impl implements Pick<Opts, "label"> {
  port = 6;
  host = "impl";
  label = "of-class";
}

export function createStore(o: { redis: Client | Opts; prefix?: string }): { name: string } {
  return { name: `store ${o.prefix ?? "none"}` };
}

export function showOpts(o: Opts): string {
  return `${o.label} ${o.host ?? "?"} ${o.port ?? 0} ${o.db ?? -1}`;
}

export function showBoth(o: Both): string {
  return `${o.label} ${o.host ?? "?"} ${o.port ?? 0}`;
}
