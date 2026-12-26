export interface Cfg { prefix?: string }
export async function ensure(name: string, cfg: Cfg = {}, tries = 3): Promise<string> {
  return `${name} ${cfg.prefix ?? "-"} ${tries}`;
}
export function opt(a: number, b?: string): string { return `${a} ${b ?? "none"}`; }
export function rest(head: string, ...tail: number[]): string { return `${head}:${tail.join(",")}`; }
export function same<T>(x: T): T { return x; }
export let counter = 1;
export function bump(): void { counter++; }
