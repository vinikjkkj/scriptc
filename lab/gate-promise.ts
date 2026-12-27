// A promise of a wider record held in a slot of the narrower one.
interface Narrow { id: number }
interface Wide extends Narrow { extra: string; run: () => number }
async function wide(): Promise<Wide> {
    return { id: 1, extra: 'e', run: () => 2 }
}
const slot: { load: Promise<Narrow> } = { load: wide() }
async function main(): Promise<void> {
    const got = await slot.load
    console.log(got.id)
    console.log(JSON.stringify(got))
}
void main()
