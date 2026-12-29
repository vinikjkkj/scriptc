// Corpus 28316: an event built with a conditional spread and a member that is undefined, printed the ways an application prints it.
interface Incoming {
  id?: string | undefined;
  expirationSeconds?: number | undefined;
  pushName?: string | undefined;
  timestampSeconds?: number | undefined;
}
function parseOptional(raw: string | undefined): number | undefined {
  return raw === undefined ? undefined : Number(raw);
}
function emit(attrs: Record<string, string>): Incoming {
  const pushName: string | undefined = attrs.notify;
  return {
    id: attrs.id,
    ...(attrs.expiration !== undefined ? { expirationSeconds: Number(attrs.expiration) } : {}),
    pushName,
    timestampSeconds: parseOptional(attrs.t),
  };
}
const defaults: Incoming = { id: "none", expirationSeconds: 0, pushName: "anonymous", timestampSeconds: 1 };
for (const raw of ['{"id":"a","t":"5"}', '{"id":"b","notify":"Bo","expiration":"60"}', '{"id":"c"}']) {
  const event = emit(JSON.parse(raw) as Record<string, string>);
  console.log(event);
  console.log(Object.keys(event).join(","), "pushName" in event, JSON.stringify(event));
  const merged: Incoming = { ...defaults, ...event };
  console.log(merged.pushName, merged.timestampSeconds, JSON.stringify(merged));
}
