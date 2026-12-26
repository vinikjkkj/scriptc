/* LAB ONLY: the message-building functions of zapo, unmodified, with every optional field set; one PROBE line each, to be diffed
 * between the Node run and the compiled run of the same bench. */
import { proto, resolveMediaPayload, resolvePlaintextMediaPayload, type Proto } from 'zapo-js'
import { applyContextInfo, resolveSendContextInfo } from '../../../src/message/context-info'
import { injectDeviceListMetadata } from '../../../src/message/crypto/icdc'
import { wrapAsViewOnce } from '../../../src/message/encode/content'

function hex(b: Uint8Array): string {
    let s = ''
    for (let i = 0; i < b.length; i += 1) s += (b[i] < 16 ? '0' : '') + b[i].toString(16)
    return s
}
const bytes = new Uint8Array([1, 2, 3, 4])
const media = {
    url: 'https://mmg.whatsapp.net/o1/v/x', directPath: '/o1/v/x', mimetype: 'application/x-probe', fileSha256: bytes, fileEncSha256: bytes,
    fileLength: 1234, mediaKey: bytes, mediaKeyTimestamp: 1700000000
}
const image: Proto.IMessage = { imageMessage: { ...media, caption: 'cap', height: 10, width: 20, jpegThumbnail: bytes, viewOnce: true } }
const video: Proto.IMessage = { videoMessage: { ...media, caption: 'cap', height: 10, width: 20, seconds: 5, gifPlayback: true, jpegThumbnail: bytes, viewOnce: true } }
const audio: Proto.IMessage = { audioMessage: { ...media, seconds: 5, ptt: true, waveform: bytes } }
const document: Proto.IMessage = { documentMessage: { ...media, caption: 'cap', fileName: 'f.pdf', title: 't', pageCount: 3, jpegThumbnail: bytes } }
const sticker: Proto.IMessage = { stickerMessage: { ...media, height: 10, width: 20, isAnimated: true, pngThumbnail: bytes } }
const all: Proto.IMessage[] = [image, video, audio, document, sticker, { ptvMessage: video.videoMessage }]

const incoming = {
    id: 'QID', remoteJid: '5511999999999@s.whatsapp.net', participant: undefined, fromMe: false, isGroup: false, isBroadcast: false,
    isNewsletter: false, senderDevice: 3, senderUsername: 'u', serverId: 7, message: { conversation: 'quoted' }
}

export function runWidthProbe(): void {
    for (let i = 0; i < all.length; i += 1) {
        const m = all[i]
        const r = resolveMediaPayload(m)
        console.log(
            'PROBE resolve ' + i + ' ' +
                (r === null ? 'null' : [r.mediaType, r.directPath, hex(r.mediaKey), r.mimetype, String(r.fileLength), r.fileSha256 ? hex(r.fileSha256) : '-', r.fileEncSha256 ? hex(r.fileEncSha256) : '-'].join('|'))
        )
        const p = resolvePlaintextMediaPayload(m)
        console.log('PROBE plain ' + i + ' ' + (p === null ? 'null' : [p.mediaType, p.directPath, p.url, p.mimetype, String(p.fileLength)].join('|')))
        const ctx = resolveSendContextInfo({
            contentLevel: { mentionedJids: ['1@s.whatsapp.net'], isSpoiler: true },
            optionsLevel: { expirationSeconds: 86400, ephemeralSettingTimestamp: 1700000000 },
            quote: incoming,
            mentions: ['2@s.whatsapp.net'],
            targetJid: '5511888888888@s.whatsapp.net'
        })
        const withCtx = applyContextInfo(m, ctx)
        const once = wrapAsViewOnce(withCtx)
        const icdc = injectDeviceListMetadata(
            { ...withCtx, messageContextInfo: { messageSecret: bytes, botMessageSecret: bytes } },
            { keyHash: bytes, timestamp: 1700000000 },
            { keyHash: bytes, timestamp: undefined },
            true
        )
        console.log('PROBE ctx ' + i + ' ' + hex(proto.Message.encode(withCtx).finish()))
        console.log('PROBE once ' + i + ' ' + hex(proto.Message.encode(once).finish()))
        console.log('PROBE icdc ' + i + ' ' + hex(proto.Message.encode(icdc).finish()))
    }
}
