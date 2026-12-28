// Three places where the census lists a width copy, run through zapo's own code; each with a control that loses a member on purpose.
import { deflateSync } from 'node:zlib'
import { createGroupCoordinator } from '../../../src/client/coordinators/WaGroupCoordinator'
import { processHistorySyncNotification } from '../../../src/client/persistence/history-sync'
import { WriteBehindPersistence } from '../../../src/client/persistence/WriteBehindPersistence'
import { createNoopLogger } from '../../../src/infra/log/types'
import { proto } from '../../../src/proto'
import { WaChatMetadataMemoryStore } from '../../../src/store/memory/chat-metadata.store'
import { WaDeviceListMemoryStore } from '../../../src/store/memory/device-list.store'
import { WaGroupMetadataMemoryStore } from '../../../src/store/memory/group-metadata.store'
import { NOOP_CONTACT_STORE, NOOP_MESSAGE_STORE, NOOP_THREAD_STORE } from '../../../src/store/noop.store'

function send(label: string, payload: unknown): void {
    console.log(label, JSON.stringify(payload))
    if (payload !== null && typeof payload === 'object') console.log(label + '.keys', Object.keys(payload).sort().join(','))
}

// controls: a stored wider row handed back as the narrower record (measured to lose the extra member on main)
interface Ctl1 { readonly a1: string }
interface Ctl1Row extends Ctl1 { readonly lost1: number }
interface Ctl2 { readonly a2: string }
interface Ctl2Row extends Ctl2 { readonly lost2: number }
interface Ctl3 { readonly a3: string }
interface Ctl3Row extends Ctl3 { readonly lost3: number }
const rows1 = new Map<string, Ctl1Row>([['k', { a1: 'x', lost1: 1 }]])
const rows2 = new Map<string, Ctl2Row>([['k', { a2: 'x', lost2: 2 }]])
const rows3 = new Map<string, Ctl3Row>([['k', { a3: 'x', lost3: 3 }]])
function ctl1(): Ctl1 | null { return rows1.get('k') ?? null }
function ctl2(): Ctl2 | null { return rows2.get('k') ?? null }
function ctl3(): Ctl3 | null { return rows3.get('k') ?? null }

async function group(): Promise<void> {
    const coordinator = createGroupCoordinator({
        queryWithContext: async () => ({
            tag: 'iq',
            attrs: { type: 'result' },
            content: [
                {
                    tag: 'group',
                    attrs: { id: '123', subject: 's', s_o: '9@lid', s_o_pn: '55@s.whatsapp.net', s_o_username: 'who', creator: '9@lid' }
                }
            ]
        })
    })
    send('group', await coordinator.queryGroupMetadata('123@g.us'))
    send('ctl-group', ctl1())
}

async function history(): Promise<void> {
    const logger = createNoopLogger()
    const writeBehind = new WriteBehindPersistence(
        { messageStore: NOOP_MESSAGE_STORE, threadStore: NOOP_THREAD_STORE, contactStore: NOOP_CONTACT_STORE },
        logger
    )
    const bytes = proto.HistorySync.encode({
        syncType: proto.HistorySync.HistorySyncType.RECENT,
        progress: 100,
        conversations: [
            { id: '5511@s.whatsapp.net', name: 'n', unreadCount: 1, messages: [{ message: { key: { id: 'A', remoteJid: '5511@s.whatsapp.net', fromMe: false }, message: { conversation: 'hi' } } }] }
        ]
    }).finish()
    await processHistorySyncNotification(
        {
            logger,
            mediaTransfer: null as never,
            writeBehind,
            sink: {
                item: (item) => {
                    if (item.kind === 'conversations') send('history', item.value)
                }
            },
            emitEvent: () => {}
        },
        { syncType: proto.Message.HistorySyncType.RECENT, initialHistBootstrapInlinePayload: deflateSync(bytes) }
    )
    send('ctl-history', ctl2())
}

async function memory(): Promise<void> {
    const chats = new WaChatMetadataMemoryStore()
    await chats.upsertChatMetadata({ chatJid: 'c', ephemeralExpiration: 60, updatedAtMs: 1000 })
    send('mem-chat', await chats.getChatMetadata('c', 2000))
    const groups = new WaGroupMetadataMemoryStore()
    await groups.upsertGroupMetadata({ groupJid: 'g', participants: ['u'], updatedAtMs: 1000 })
    send('mem-group', await groups.getGroupMetadata('g', 2000))
    const devices = new WaDeviceListMemoryStore()
    await devices.upsertUserDevicesBatch([{ userJid: 'u', deviceJids: ['u:1'], updatedAtMs: 1000 }])
    send('mem-device', (await devices.getUserDevicesBatch(['u'], 2000))[0])
    send('ctl-memory', ctl3())
    chats.destroy?.()
    groups.destroy?.()
    devices.destroy?.()
}

async function main(): Promise<void> {
    await group()
    await history()
    await memory()
}

void main().then(() => process.exit(0))
