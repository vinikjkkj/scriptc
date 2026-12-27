'use strict';
function Conversation(p) {
    this.participant = [];
    if (p) for (var k = Object.keys(p), i = 0; i < k.length; ++i) if (p[k[i]] != null) this[k[i]] = p[k[i]];
}
Conversation.prototype.id = '';
Conversation.prototype.newJid = null;
Conversation.prototype.name = null;
Conversation.decode = function () {
    var m = new Conversation();
    m.id = 'x';
    return m;
};
exports.Conversation = Conversation;
