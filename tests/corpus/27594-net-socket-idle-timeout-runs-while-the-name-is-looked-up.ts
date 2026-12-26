// socket.setTimeout counts from the call, so it expires while the name is still being looked up (here a lookup that
// never answers): 'timeout' fires, and destroy() ends the socket with 'close' and no 'error'.
import net from "node:net";

const hold = setTimeout(() => console.log("WRONG: the idle timer never fired"), 3000);
const lookup = (host: any, opts: any, cb: any) => {
  console.log("lookup asked", host);
};
const s: any = new net.Socket();
s.on("connect", () => console.log("WRONG connect"));
s.connect({ port: 17927, host: "nowhere.invalid", lookup });
s.on("error", () => console.log("WRONG error"));
console.log("connecting", s.connecting);
s.on("close", (hadError: boolean) => {
  console.log("close", hadError, "destroyed", s.destroyed);
  clearTimeout(hold);
});
s.setTimeout(50, () => {
  console.log("timeout");
  s.destroy();
});
