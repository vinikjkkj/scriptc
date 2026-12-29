// a record with an AbortSignal seen through a narrower type: `in` answers from the record itself
interface Request {
  url?: string;
  timeoutMs?: number;
  tries: number;
  signal?: AbortSignal;
}
interface Encrypted extends Request {
  mediaType: string;
}
type Resolved = Pick<Request, "url" | "timeoutMs" | "tries">;
function resolve(r: Resolved): string {
  const keys = ("url" in r ? "U" : "-") + ("timeoutMs" in r ? "T" : "-") + ("tries" in r ? "R" : "-");
  return keys + "|" + (r.url ?? "none") + "|" + String(r.timeoutMs ?? 0) + "|" + String(r.tries);
}
function send(e: Encrypted): void {
  console.log(resolve(e));
  console.log((e.signal ? "signal" : "no signal") + " " + e.mediaType);
}
send({ url: "u", timeoutMs: 5, tries: 1, mediaType: "history", signal: new AbortController().signal });
send({ tries: 2, mediaType: "image" });
send({ tries: 3, mediaType: "audio", url: undefined, signal: new AbortController().signal });
