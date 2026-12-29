/* The check mode of the compiler's kept answers. SCRIPTC_CHECK_LOWER_MEMOS=1 recomputes every answer a memo serves and fails the build on a
 * difference; =plant:<memo> serves a wrong kept answer from that memo, a POSITIVE CONTROL the check has to catch. */
export const MEMO_CHECK: string | undefined = process.env.SCRIPTC_CHECK_LOWER_MEMOS ?? "1";

let recomputing = 0;

/** True while a served answer is being recomputed: memos are neither read nor written then, so the recomputation owes them nothing. */
export function memoBypassed(): boolean {
  return recomputing !== 0;
}

/** The kept answer, checked against a fresh computation (only called when MEMO_CHECK is set). */
export function checkedAnswer<T>(memo: string, kept: T, planted: T, recompute: () => T): T {
  const served = MEMO_CHECK === `plant:${memo}` ? planted : kept;
  recomputing++;
  let fresh: T;
  try {
    fresh = recompute();
  } finally {
    recomputing--;
  }
  if (fresh !== served) {
    const message = `stale ${memo} memo: kept ${String(served)}, computed ${String(fresh)}`;
    // Written out too: a probe in lowering may catch the error, and a stale answer must not go unseen for that.
    process.stderr.write(`scriptc: ${message}\n`);
    throw new Error(message);
  }
  return served;
}
