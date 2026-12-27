export function Conversation(p) {
  this.messages = [];
  if (p) for (let k = Object.keys(p), i = 0; i < k.length; ++i) if (p[k[i]] != null) this[k[i]] = p[k[i]];
}
Conversation.prototype.id = "";
Conversation.prototype.newJid = null;
Conversation.prototype.name = null;

export function decode() {
  const m = new Conversation();
  m.id = "x";
  return m;
}
