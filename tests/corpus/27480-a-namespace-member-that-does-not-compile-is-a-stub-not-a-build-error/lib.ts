export function direct(o: number): number { return o + new Intl.RelativeTimeFormat("en").format(o, "day").length; }
export function through(o: number): number { return direct(o) + 1; }
export function fine(a: string): string { return "fine " + a; }
