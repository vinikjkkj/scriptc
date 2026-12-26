/* The emitted text of a module as a list of BLOCKS: the text is `blocks.join("\n")`, and no step of the compiler builds that
 * string. A program the size of zapo emits hundreds of megabytes, and every whole-text join or rewrite was one more copy of it
 * on the heap. A block ends on a line boundary, so anything that reads or rewrites whole lines works block by block. */

/** Characters after which a block is closed. */
export const TEXT_BLOCK_CHARS = 1 << 22;

/** `lines` joined into blocks. CONSUMES `lines`: each line is dropped as its block is built, so both forms are never alive. */
export function textBlocks(lines: string[], size: number = TEXT_BLOCK_CHARS): string[] {
  const blocks: string[] = [];
  let from = 0;
  let chars = 0;
  for (let i = 0; i < lines.length; i++) {
    chars += lines[i]!.length + 1;
    if (chars < size && i !== lines.length - 1) continue;
    blocks.push(lines.slice(from, i + 1).join("\n"));
    lines.fill("", from, i + 1);
    from = i + 1;
    chars = 0;
  }
  if (blocks.length === 0) blocks.push("");
  lines.length = 0;
  return blocks;
}
