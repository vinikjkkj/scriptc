/** The `cap` of an immortal string literal of `len` bytes: the length, or - when the text starts with a lone low surrogate or
 * ends with a lone high one - the mark scr_runtime.h's SCR_STR_HALF_* describes, so a later join completes the pair. The
 * bytes themselves hold U+FFFD for the half. */
export function strLiteralCap(text: string, len: number): number {
  const first = text.charCodeAt(0);
  const last = text.charCodeAt(text.length - 1);
  const head = first >= 0xdc00 && first <= 0xdfff;
  const tail = last >= 0xd800 && last <= 0xdbff;
  if (!head && !tail) return len;
  return 0xf0000000 + (head ? 0x00100000 + (first - 0xdc00) : 0) + (tail ? 0x00200000 + (last - 0xd800) * 1024 : 0);
}
