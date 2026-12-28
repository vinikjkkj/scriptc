// A record that views an object reads a member whose type has methods (the view rewrite coerces it on every read).
interface MsgStore { get(k: string): string }
interface Holder { readonly messages: MsgStore; readonly label: string }

class MsgSql implements MsgStore {
  private readonly id: string
  constructor(id: string) { this.id = id }
  get(k: string): string { return this.id + ':' + k }
}

function viewOf<T>(value: unknown): T {
  return value as T
}

function main(): void {
  const source = { messages: new MsgSql('a'), label: 'first', extra: 1 }
  const view = viewOf<Holder>(source)
  console.log(view.messages.get('k'), view.label)
  console.log(typeof view.messages)
  source.messages = new MsgSql('b')
  console.log(view.messages.get('k'))
  const held = view.messages
  source.messages = new MsgSql('c')
  console.log(held.get('k'), view.messages.get('k'))
}

main()
