// A node passed to an `unknown` slot becomes a view; its child array read back is the array it was built with.
interface BinaryNode {
  readonly tag: string
  attrs: Record<string, string>
  content?: Uint8Array | string | BinaryNode[]
}
function findNodeChild(node: BinaryNode, tag: string): BinaryNode | undefined {
  const content = node.content
  if (!Array.isArray(content)) return undefined
  for (let i = 0; i < content.length; i += 1) {
    if (content[i].tag === tag) return content[i]
  }
  return undefined
}
function childrenByTag(node: BinaryNode, tag: string): BinaryNode[] {
  const out: BinaryNode[] = []
  const content = node.content
  if (!Array.isArray(content)) return out
  for (const child of content) if (child.tag === tag) out.push(child)
  return out
}
const seen: unknown[] = []
function log(x: unknown): void {
  seen.push(x)
}

const b: BinaryNode = { tag: "b", attrs: { x: "1" }, content: [{ tag: "leaf", attrs: {} }] }
const kids: BinaryNode[] = [{ tag: "a", attrs: {} }, b, { tag: "a", attrs: { y: "2" } }]
const root: BinaryNode = { tag: "r", attrs: {}, content: kids }
log(root)
const c = findNodeChild(root, "b")
console.log(c?.tag, c?.attrs.x, c === b, findNodeChild(root, "b") === c)
console.log(root.content === kids, root.content === root.content, childrenByTag(root, "a").length)
console.log(findNodeChild(c as BinaryNode, "leaf")?.tag, findNodeChild(root, "zz") === undefined)

// writes through the original element are seen through the crossed copy and through the reads
b.attrs.x = "2"
console.log(findNodeChild(root, "b")?.attrs.x, JSON.stringify(seen[0]))

// writes through the dynamic side: a member of an element, then the array itself
const s: any = seen[0]
s.content[0].tag = "a2"
console.log(findNodeChild(root, "a2")?.tag, findNodeChild(root, "a")?.attrs.y, childrenByTag(root, "a").length)
s.content.reverse()
const after = root.content as BinaryNode[]
console.log(after.map((n) => n.tag).join(","), after.length)
s.content[0] = { tag: "z", attrs: {} }
console.log(findNodeChild(root, "z")?.tag, (root.content as BinaryNode[])[0].tag)
s.content.push({ tag: "d", attrs: {} })
console.log(findNodeChild(root, "d")?.tag, findNodeChild(root, "b")?.attrs.x)
console.log(JSON.stringify(seen[0]))
console.log(Object.keys(root), Array.isArray(root.content))
