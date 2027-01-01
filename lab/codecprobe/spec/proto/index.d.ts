export namespace waproto {
  class RecordStructure {
    currentSession: object | null
    previousSessions: object[]
    static encode(m: object): { finish(): Uint8Array }
    static decode(r: Uint8Array): RecordStructure
  }
}
