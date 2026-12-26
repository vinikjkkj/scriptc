export function escapeHtml(s: string): string {
  return s.replace(/</g, "&lt;");
}
export function span(s: string, offset: number = 0): string {
  return `${offset}:${s}`;
}
export function group(a: string, offset: number = 0): string[] {
  return [a, String(offset)];
}
