export interface IConversation { id?: string | null; newJid?: string | null; name?: string | null; unreadCount?: number | null; participant?: string[] | null }
export declare class Conversation implements IConversation {
  constructor(p?: IConversation)
  id: string
  newJid?: string | null
  name?: string | null
  unreadCount?: number | null
  participant: string[]
}
export declare function decode(): Conversation
