// Takes the port a program frees by closing a listener that never had a connection handler, before the program hears of
// the close: what another process's listen(0) does now and then.
import net from "node:net";

const close = net.Server.prototype.close;
net.Server.prototype.close = function (done) {
  if (this.listenerCount("connection") > 0 || this.address() === null) return close.call(this, done);
  const { port } = this.address();
  return close.call(this, () => {
    const squatter = net.createServer(() => {});
    squatter.listen(port, "127.0.0.1", () => {
      squatter.unref();
      done?.();
    });
  });
};
