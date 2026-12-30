// The client refuses the same before the request exists.
import * as http from "node:http";

function attempt(label: string, headers: Record<string, string>): void {
  try {
    const req = http.request({ host: "127.0.0.1", port: 1, headers: headers });
    req.on("error", () => {});
    req.destroy();
    console.log(label, "accepted");
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    console.log(label, err.name, err.code, err.message);
  }
}

attempt("value", { "x-a": "1\r\nx-injected: 1" });
attempt("name", { "x bad": "1" });
attempt("second", { "x-a": "1", "x-b": "2\n" });
attempt("fine", { "x-a": "a\té~" });
