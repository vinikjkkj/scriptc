// `this[k] = null` in a constructor and an instance of another class written there from outside (ws's event target).
const kTarget = Symbol("kTarget");
class Event {
  constructor(type) { this[kTarget] = null; this.kind = type; }
  get target() { return this[kTarget]; }
}
class Socket {
  fire(handler) {
    const event = new Event("open");
    console.log(event.target);
    event[kTarget] = this;
    handler(event);
  }
}
const socket = new Socket();
socket.fire((e) => console.log(e.kind, e.target === socket));
