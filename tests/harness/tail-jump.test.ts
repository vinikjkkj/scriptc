/* A tail call must not read its target from a frame it has already released. clang can fold the load into the jump that leaves the function
 * (`add $0x168,%rsp; pop ...; jmp *-0x180(%rsp)`): below the stack pointer and past the 128-byte red zone of x86-64 Linux, where a signal
 * handler's frame overwrites the address about to be jumped to. scr_weak_dyn_set did exactly that. The program below links it, and no jump
 * anywhere in the binary may read further below the stack pointer than the red zone. */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const cli = join(import.meta.dirname, "../../packages/cli/dist/main.js");
const RED_ZONE = 0x80;

/** The `function: instruction` of every indirect jump whose target lies below the red zone, in `objdump -d --no-show-raw-insn` text. */
function jumpsBelowTheRedZone(asm: string): string[] {
  const found: string[] = [];
  let fn = "";
  for (const line of asm.split("\n")) {
    const head = /^[0-9a-f]+ <(.*)>:$/.exec(line);
    if (head) {
      fn = head[1]!;
      continue;
    }
    const jump = /\bjmpq?\s+\*-0x([0-9a-f]+)\(%rsp/.exec(line);
    if (jump && Number.parseInt(jump[1]!, 16) > RED_ZONE) found.push(`${fn}: ${jump[0]}`);
  }
  return found;
}

const haveObjdump = process.platform === "linux" && process.arch === "x64" && spawnSync("objdump", ["--version"]).status === 0;

describe("no jump reads its target from a released frame", () => {
  test("the matcher sees the shape and leaves the red zone alone", () => {
    const asm = [
      "0000000000024620 <scr_weak_dyn_set>:",
      "   24655:\tadd    $0x168,%rsp",
      "   24662:\tjmp    *-0x180(%rsp)",
      "0000000000024700 <leaf>:",
      "   24700:\tjmp    *-0x8(%rsp)",
    ].join("\n");
    expect(jumpsBelowTheRedZone(asm)).toEqual(["scr_weak_dyn_set: jmp    *-0x180(%rsp"]);
  });

  const skipped = haveObjdump ? "" : ` (skipped: reads an x86-64 Linux binary with objdump, not available on ${process.platform}/${process.arch})`;
  test.skipIf(!haveObjdump)(`in a binary with an untyped WeakMap set${skipped}`, () => {
    const dir = mkdtempSync(join(tmpdir(), "scriptc-tailjump-test-"));
    const entry = join(dir, "app.ts");
    writeFileSync(
      entry,
      'const seen = new WeakMap<object, Uint8Array>();\nconst key: object = [1, 2];\nseen.set(key, new Uint8Array(1));\nconsole.log(seen.has(key));\n',
    );
    const out = join(dir, "app");
    const built = spawnSync(process.execPath, [cli, "build", entry, "-o", out], { cwd: dir, encoding: "utf8", timeout: 600_000 });
    expect(built.status, built.stderr).toBe(0);
    const asm = execFileSync("objdump", ["-d", "--no-show-raw-insn", out], { encoding: "utf8", maxBuffer: 1 << 28 });
    // the path that carried the jump is in the binary, so an empty answer means something
    expect(asm).toContain("<scr_weak_dyn_set>:");
    expect(jumpsBelowTheRedZone(asm)).toEqual([]);
  });
});
