export interface IConv { id?: string | null; newJid?: string | null; name?: string | null; participant?: string[] | null }
export declare class Conversation implements IConv {
    constructor(p?: IConv)
    id: string
    newJid?: string | null
    name?: string | null
    participant: string[]
    static decode(): Conversation
}
