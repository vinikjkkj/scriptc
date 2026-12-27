import { queryObjects } from "node:v8";
import { Socket } from "node:net";

const error = console.error;
console.error = (...a) => {
  if (a[0] === "CHECK") process.stderr.write(`SOCKLIVE ${queryObjects(Socket, { format: "count" })}\n`);
  error(...a);
};
