/* The training command a project states once: `"scriptc": { "pgoRun": "<cmd>" }` in its package.json. Only the package.json of the
 * project being built is read -- the nearest one at or above the entry, never one under node_modules -- so a dependency cannot name a
 * command to run. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";

export interface PgoConfig {
  /** The package.json that states it, and its directory: where the command runs. */
  file: string;
  dir: string;
  run: string;
  signal?: string;
  timeout?: number;
}

export function projectDir(entry: string): string {
  for (let dir = dirname(resolve(entry)); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "package.json"))) return dir;
    if (dirname(dir) === dir) return dirname(resolve(entry));
  }
}

/** The project's training command, `null` when it states none, or why what it states cannot be used. */
export function readPgoConfig(entry: string): PgoConfig | { refusal: string } | null {
  const dir = projectDir(entry);
  const file = join(dir, "package.json");
  if (dir.split(sep).includes("node_modules") || !existsSync(file)) return null;
  let stated: unknown;
  try {
    stated = (JSON.parse(readFileSync(file, "utf8")) as { scriptc?: unknown } | null)?.scriptc;
  } catch {
    return null; // the build itself reports a package.json it cannot read
  }
  if (typeof stated !== "object" || stated === null || !("pgoRun" in stated)) return null;
  const { pgoRun, pgoSignal, pgoTimeout } = stated as { pgoRun?: unknown; pgoSignal?: unknown; pgoTimeout?: unknown };
  if (typeof pgoRun !== "string" || pgoRun.trim() === "") return { refusal: `${file}: "scriptc.pgoRun" is not a command` };
  if (pgoSignal !== undefined && typeof pgoSignal !== "string") return { refusal: `${file}: "scriptc.pgoSignal" is not a string` };
  if (pgoTimeout !== undefined && !(typeof pgoTimeout === "number" && pgoTimeout > 0)) return { refusal: `${file}: "scriptc.pgoTimeout" is not a positive number of seconds` };
  return { file, dir, run: pgoRun, ...(pgoSignal === undefined ? {} : { signal: pgoSignal }), ...(pgoTimeout === undefined ? {} : { timeout: pgoTimeout }) };
}

/** True the first time it is asked about a project, and never again; false where that cannot be remembered. */
export function firstHintFor(entry: string): boolean {
  const marker = join(homedir(), ".cache", "scriptc", "hints", createHash("sha256").update(projectDir(entry)).digest("hex"));
  if (existsSync(marker)) return false;
  try {
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, "", { flag: "wx" });
    return true;
  } catch {
    return false;
  }
}

/* -- What this machine remembers about a project ------------------------------------------------------------------------------------
 * Beside the hint marker: the answers to "run this command?", one per command text, and the last training of each entry with the
 * sources it was built from, so that a training which gave no order is not paid again until the command or a source changes. */
interface Memory {
  answers: Record<string, boolean>;
  tried: Record<string, { command: string; ok: boolean; sources: Record<string, string> }>;
}

const sha = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");
const commandKey = (c: Pick<PgoConfig, "run" | "signal" | "timeout">): string => sha(JSON.stringify([c.run, c.signal ?? null, c.timeout ?? null]));
const memoryFile = (entry: string): string => join(homedir(), ".cache", "scriptc", "training", `${sha(projectDir(entry))}.json`);
const hashFile = (path: string): string => (existsSync(path) ? sha(readFileSync(path)) : "missing");

function recall(entry: string): Memory {
  try {
    const m = JSON.parse(readFileSync(memoryFile(entry), "utf8")) as Partial<Memory>;
    return { answers: m.answers ?? {}, tried: m.tried ?? {} };
  } catch {
    return { answers: {}, tried: {} };
  }
}

function remember(entry: string, change: (m: Memory) => void): void {
  const m = recall(entry);
  change(m);
  try {
    mkdirSync(dirname(memoryFile(entry)), { recursive: true });
    writeFileSync(memoryFile(entry), JSON.stringify(m));
  } catch {
    // nothing to remember with: the question is asked again
  }
}

export const answerFor = (entry: string, config: PgoConfig): boolean | undefined => recall(entry).answers[commandKey(config)];
export const rememberAnswer = (entry: string, config: Pick<PgoConfig, "run" | "signal" | "timeout">, yes: boolean): void =>
  remember(entry, (m) => { m.answers[commandKey(config)] = yes; });

export const rememberTraining = (entry: string, config: PgoConfig, ok: boolean, sources: readonly string[]): void =>
  remember(entry, (m) => {
    m.tried[resolve(entry)] = { command: commandKey(config), ok, sources: Object.fromEntries(sources.map((s) => [s, hashFile(s)])) };
  });

/** The last training of this entry, if it ran this command on these very sources. */
export function sameTraining(entry: string, config: PgoConfig): { ok: boolean } | null {
  const t = recall(entry).tried[resolve(entry)];
  if (t === undefined || t.command !== commandKey(config)) return null;
  const files = Object.entries(t.sources);
  return files.length > 0 && files.every(([path, hash]) => hashFile(path) === hash) ? { ok: t.ok } : null;
}

/** y/N on the terminal; anything but yes, or no line at all, is no. */
export async function askToRun(config: PgoConfig): Promise<boolean> {
  process.stderr.write(`scriptc: ${config.file} asks to run this command on this machine, to record the layout order:\n  ${config.run}\nRun it? [y/N] `);
  const rl = createInterface({ input: process.stdin, terminal: false });
  const line = await new Promise<string>((answer) => {
    rl.once("line", answer);
    rl.once("close", () => answer(""));
  });
  rl.close();
  return /^\s*y(es)?\s*$/i.test(line);
}

/** `--pgo-run "<cmd>" --save`: the command goes into the project's package.json, or why it cannot. */
export function savePgoConfig(entry: string, run: string, signal?: string, timeout?: number): string | null {
  const dir = projectDir(entry);
  const file = join(dir, "package.json");
  if (dir.split(sep).includes("node_modules") || !existsSync(file)) return `--save: there is no package.json of the project at or above ${entry}`;
  const text = readFileSync(file, "utf8");
  const json = JSON.parse(text) as Record<string, unknown>;
  json["scriptc"] = { ...(json["scriptc"] as object | undefined), pgoRun: run, ...(signal === undefined ? {} : { pgoSignal: signal }), ...(timeout === undefined ? {} : { pgoTimeout: timeout }) };
  writeFileSync(file, `${JSON.stringify(json, null, /^[ \t]+/m.exec(text)?.[0] ?? 2)}\n`);
  return null;
}
