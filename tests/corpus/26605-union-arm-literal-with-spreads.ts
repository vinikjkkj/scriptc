// A literal with spreads into a union of records: the discriminant it writes chooses the arm, whatever the spreads carry.
interface Node {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly content?: Uint8Array | string | readonly Node[];
}
interface Common {
  readonly rawNode: Node;
  readonly stanzaId: string | undefined;
  readonly chatJid: string | undefined;
  readonly stanzaType: string | undefined;
  readonly offline: boolean | undefined;
}
interface Fields extends Common {
  readonly productSurface: string;
}
interface Off extends Fields {
  readonly kind: "offboarding";
}
interface Status extends Fields {
  readonly kind: "onboarding_status";
  readonly status: string;
  readonly providerId?: string;
}
interface Sync extends Common {
  readonly kind: "sync";
  readonly productSurface?: undefined;
}
type Ev = Off | Status | Sync;

function buildBase(node: Node) {
  return {
    rawNode: node,
    stanzaId: node.attrs.id,
    chatJid: node.attrs.from,
    stanzaType: node.attrs.type,
    offline: node.attrs.offline !== undefined,
  };
}
type SurfaceBase = ReturnType<typeof buildBase> & { readonly productSurface: string };

function parse(child: Node, base: SurfaceBase): Ev | null {
  if (!child.attrs.status) return null;
  const providerId: string | null = child.attrs.provider ? child.attrs.provider : null;
  return {
    ...base,
    kind: "onboarding_status",
    status: child.attrs.status,
    ...(providerId !== null ? { providerId } : {}),
  };
}

const node: Node = { tag: "n", attrs: { id: "i", from: "f", type: "t" } };
for (const attrs of [{ status: "s", provider: "p" }, { status: "s" }, {}] as Record<string, string>[]) {
  const ev = parse({ tag: "c", attrs }, { ...buildBase(node), productSurface: "ps" });
  if (ev && ev.kind === "onboarding_status") console.log(ev.stanzaId, ev.chatJid, ev.offline, ev.productSurface, ev.status, ev.providerId, "providerId" in ev);
  else console.log(ev === null);
}
