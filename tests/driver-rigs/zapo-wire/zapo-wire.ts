// Lab probe: which conversion changes a decoded Conversation's own keys. Each line is compared with Node.
import { proto, type Proto } from "zapo-js";

function canon(value: unknown, depth: number): unknown {
  if (value === undefined) return "<undefined>";
  if (value === null) return null;
  if (typeof value === "bigint") return `<bigint ${value.toString()}>`;
  if (typeof value !== "object") return value;
  if (value instanceof Uint8Array) return `<bytes ${value.length}>`;
  if (Array.isArray(value)) return value.map((item: unknown) => canon(item, depth + 1));
  const out: Record<string, unknown> = {};
  const source = value as Record<string, unknown>;
  for (const key of Object.keys(source)) out[key] = canon(source[key], depth + 1);
  return out;
}
const say = (label: string, value: unknown): void => console.log(`app ${label} ${JSON.stringify(canon(value, 0))}`);

type Item =
  | { readonly kind: "conversations"; readonly value: Omit<Proto.IConversation, "messages"> }
  | { readonly kind: "conversations.messages"; readonly conversationId: string; readonly value: Proto.IHistorySyncMsg };

function deliver(item: Item): void {
  say("a item", item);
  if (item.kind !== "conversations") return;
  say("b value", item.value);
  console.log("app b in", "messages" in item.value, "newJid" in item.value, item.value.newJid === null);
}

const bytes = proto.Conversation.encode({ id: "x@s.whatsapp.net", name: "z", unreadCount: 2 }).finish();
const conversation = proto.Conversation.decode(bytes);
say("c class", conversation);
console.log("app c in", "messages" in conversation, "newJid" in conversation);
const unknownValue: unknown = proto.Conversation.decode(bytes);
say("d unknown", unknownValue);
const asInterface: Proto.IConversation = conversation;
say("e interface", asInterface);
const omitted: Omit<Proto.IConversation, "messages"> = conversation;
console.log("app f in", "messages" in omitted, "newJid" in omitted);
say("g omit after", conversation);
deliver({ kind: "conversations", value: conversation });
deliver({ kind: "conversations", value: proto.Conversation.decode(bytes) });
deliver({ kind: "conversations", value: asInterface });

function image(thumb: Uint8Array | undefined, width: number | undefined): Proto.IMessage {
  return { imageMessage: { caption: "c", jpegThumbnail: thumb, width } };
}
say("h present undefined", image(undefined, undefined));
const late: Proto.IMessage = image(undefined, 1);
say("i encoded back", proto.Message.decode(proto.Message.encode(late).finish()));
const text: Proto.Message.IExtendedTextMessage = { text: "t" };
text.matchedText = "m";
text.previewType = 0;
text.title = "T";
text.description = "d";
say("j write order", { extendedTextMessage: text });
