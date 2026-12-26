// An Error subclass instance handed to the request through an agent's callback, and to destroy(), stays that instance.
const http = require("http");
class Boom extends Error {
  constructor(message, options) {
    super(message);
    this.options = options;
  }
}
function show(label, e) {
  console.log(label, JSON.stringify(e.message), e.name, String(e), e instanceof Error, e instanceof Boom, Object.keys(e).join(), e.options.at);
}
class Ag extends http.Agent {
  createSocket(req, options, cb) {
    Promise.resolve().then(async () => { throw new Boom("refused here", { at: "agent" }); }).then(() => {}, (err) => cb(err));
  }
}
const first = http.request({ host: "127.0.0.1", port: 1, agent: new Ag() });
first.on("error", (e) => {
  show("callback", e);
  const second = http.request({ host: "127.0.0.1", port: 1 });
  second.on("error", (e2) => show("destroy", e2));
  second.destroy(new Boom("destroyed", { at: "destroy" }));
});
first.end();
