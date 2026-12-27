import * as https from "node:https";

const port = Number(process.argv[2]);
const size = Number(process.argv[3]);
const count = Number(process.argv[4]);
let done = 0;
let total = 0;
function one(): void {
  https.get({ host: "127.0.0.1", port, path: "/" + size, rejectUnauthorized: false }, (res) => {
    res.on("data", (d: Buffer) => { total += d.length; });
    res.on("end", () => {
      done++;
      if (done < count) one();
      else {
        console.log("got", total);
        process.exit(0);
      }
    });
  });
}
one();
