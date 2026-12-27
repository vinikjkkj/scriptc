interface Img { url?: string; caption?: string; width?: number; viewOnce?: boolean }
interface Aud { url?: string; seconds?: number; viewOnce?: boolean }
interface Msg { imageMessage?: Img | null; audioMessage?: Aud | null; viewOnceMessage?: { message?: Msg } | null }
const FIELDS = ['imageMessage', 'audioMessage'] as const
function wrap(message: Msg): Msg {
    for (const field of FIELDS) {
        const media = message[field]
        if (media) return { ...message, [field]: { ...media, viewOnce: true } }
    }
    return message
}
console.log(JSON.stringify(wrap({ imageMessage: { url: 'u', caption: 'c', width: 3 } })))
console.log(JSON.stringify(wrap({ audioMessage: { url: 'a', seconds: 9 } })))
