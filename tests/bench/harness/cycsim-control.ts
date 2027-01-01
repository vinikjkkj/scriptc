// Positive control of the census: a graph held by an armed timer lies behind it; with the timer cleared it does not.
type Hub = { kids: Kid[]; tag: string }
type Kid = { i: number; back: Hub }
type Ring = { h: Hub; self: Ring | null }
function build(): Hub {
    const hub: Hub = { kids: [], tag: 'hub' }
    for (let i = 0; i < 500; i++) hub.kids.push({ i, back: hub })
    return hub
}
function churn(hub: Hub, n: number): void {
    for (let k = 0; k < n; k++) {
        const o: Ring = { h: hub, self: null }
        o.self = o
    }
}
function main(): void {
    const hub = build()
    const t = setTimeout(() => console.log(hub.tag), 60000)
    churn(hub, 2000)
    console.error('CONTROL armed-done')
    clearTimeout(t)
    churn(hub, 2000)
    console.error('CONTROL cleared-done')
    console.log(hub.kids.length)
}
main()
