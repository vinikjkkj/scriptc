// pbjs static-module shape: own keys only for what the wire carried, the rest defaults on the prototype.
export function Conversation(p) {
  this.participant = [];
  if (p) for (let k = Object.keys(p), i = 0; i < k.length; ++i) if (p[k[i]] != null) this[k[i]] = p[k[i]];
}
Conversation.prototype.id = "";
Conversation.prototype.newJid = null;
Conversation.prototype.name = null;
Conversation.prototype.unreadCount = null;

export function decode() {
  const m = new Conversation();
  m.id = "x";
  return m;
}
