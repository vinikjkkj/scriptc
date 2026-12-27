// zapo's media builder shape (client/messaging/messages.ts): a literal of two spreads and members that may be undefined.
type Image = { url?: string | null; mimetype?: string | null; caption?: string | null; width?: number | null; height?: number | null; jpegThumbnail?: Uint8Array | null; metadataUrl?: string | null }
type Message = { imageMessage?: Image | null }
type Send = { type: 'image'; media: string; caption?: string; width?: number; jpegThumbnail?: Uint8Array }
function spread(c: Send): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const key in c) {
    if (key !== 'type' && key !== 'media') result[key] = (c as unknown as Record<string, unknown>)[key]
  }
  return result
}
function canon(value: unknown): unknown {
  if (value === undefined) return '<undefined>'
  if (value === null || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  const source = value as Record<string, unknown>
  for (const key of Object.keys(source)) out[key] = canon(source[key])
  return out
}
const say = (label: string, value: unknown): void => console.log(label, JSON.stringify(canon(value)))
const uploaded: { url: string; metadataUrl?: string } = { url: 'u' }
const processed: { width?: number; height?: number; jpegThumbnail?: Uint8Array } = {}
function build(content: Send): Message {
  return {
    imageMessage: {
      ...spread(content),
      ...uploaded,
      width: content.width ?? processed.width,
      height: processed.height,
      jpegThumbnail: content.jpegThumbnail ?? processed.jpegThumbnail,
      metadataUrl: uploaded.metadataUrl,
    },
  } as Message
}
function plain(content: Send): Message {
  return { imageMessage: { url: uploaded.url, caption: content.caption, jpegThumbnail: content.jpegThumbnail ?? processed.jpegThumbnail, metadataUrl: uploaded.metadataUrl } }
}
const content: Send = { type: 'image', media: 'm', caption: 'c' } as Send & { height?: number }
say('spread', build(content))
say('plain', plain(content))
const message: Message = build(content)
say('member', message.imageMessage)
