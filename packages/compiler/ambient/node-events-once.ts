// events.once(emitter, name, options), a port of Node 24.15's (lib/events.js). It joins the program only when the program
// calls it (node-agent-port.ts).

class AbortError extends Error {
  code = "ABORT_ERR";
  constructor(cause: unknown) {
    super("The operation was aborted", { cause });
    this.name = "AbortError";
  }
}

export function scEventsOnce(emitter: any, name: any): Promise<any[]> {
  return scEventsOnceWith(emitter, name, undefined);
}

export async function scEventsOnceWith(emitter: any, name: any, options: { signal?: AbortSignal } | undefined): Promise<any[]> {
  const signal = options === undefined ? undefined : options.signal;
  if (signal !== undefined && signal.aborted) throw new AbortError(signal.reason);
  return new Promise<any[]>((resolve, reject) => {
    let abort: (() => void) | undefined;
    const settled = (): void => {
      if (abort !== undefined) signal!.removeEventListener("abort", abort);
    };
    let errorListener: ((error: unknown) => void) | undefined;
    const resolver = (...args: unknown[]): void => {
      if (errorListener !== undefined) emitter.removeListener("error", errorListener);
      settled();
      resolve(args);
    };
    const emits = typeof emitter.on === "function";
    if (emits) {
      emitter.once(name, resolver);
      if (name !== "error") {
        errorListener = (error: unknown): void => {
          emitter.removeListener(name, resolver);
          settled();
          reject(error);
        };
        emitter.once("error", errorListener);
      }
    } else {
      emitter.addEventListener(name, resolver, { once: true });
    }
    if (signal !== undefined) {
      abort = (): void => {
        if (emits) {
          emitter.removeListener(name, resolver);
          if (errorListener !== undefined) emitter.removeListener("error", errorListener);
        } else {
          emitter.removeEventListener(name, resolver);
        }
        reject(new AbortError(signal.reason));
      };
      signal.addEventListener("abort", abort, { once: true });
    }
  });
}
