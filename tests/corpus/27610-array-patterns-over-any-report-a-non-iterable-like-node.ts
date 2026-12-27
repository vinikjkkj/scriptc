// An array pattern over a value that is not iterable: the TypeError's text differs between an assignment, a declaration and a
// parameter, and between the kinds of value.
const holder: any = { missing: undefined, count: 7, plain: {}, nothing: null }
const absent: any = undefined
const count: any = 1.5
function make(): any {
  return undefined
}
function report(run: () => void): void {
  try {
    run()
    console.log('ok')
  } catch (error) {
    console.log((error as Error).message)
  }
}
const wrapped: any = [undefined]
let x: any
let y: any

report(() => { [x] = absent })
report(() => { [] = absent })
report(() => { [x] = count })
report(() => { [x] = holder.missing })
report(() => { [x] = holder.plain })
report(() => { [x] = holder.nothing })
report(() => { [x] = make() })
report(() => { [[x]] = wrapped })
report(() => { y = ([x] = absent) })

report(() => { const [z] = absent; console.log(z) })
report(() => { const [z] = count; console.log(z) })
report(() => { const [z] = holder.missing; console.log(z) })
report(() => { const [z] = holder.plain; console.log(z) })
report(() => { const [z] = make(); console.log(z) })

function first([head]: any): void {
  console.log(head)
}
report(() => first(absent))
report(() => first(count))
report(() => first(holder.plain))
report(() => first(holder.nothing))
report(() => first(['a']))
