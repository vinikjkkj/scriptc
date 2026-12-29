declare function take(s: string): void;
export function f(version: string): void {
  const parts = version.split(".");
  take(parts[3]);
  const [a, b] = version.split("@");
  take(b);
}
