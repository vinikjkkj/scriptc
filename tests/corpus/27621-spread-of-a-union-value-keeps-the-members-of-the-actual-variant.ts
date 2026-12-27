// A spread over a union-typed value copies the members of the variant that is actually there.
interface Img { url: string; caption?: string; width?: number }
interface Vid { url: string; seconds?: number; gif?: boolean }
type Media = Img | Vid
function pick(n: number): Media {
    return n === 0 ? { url: 'i', caption: 'c', width: 3 } : { url: 'v', seconds: 9, gif: true }
}
function mark(media: Media): Media {
    return { ...media, url: media.url + '!' }
}
function copy(media: Media): Media {
    return { ...media }
}
function show(media: Media): void {
    console.log(JSON.stringify(media))
}
for (const n of [0, 1]) {
    const media = pick(n)
    show(copy(media))
    show(mark(media))
    const made: Media = { ...media }
    show(made)
    show({ ...(n === 0 ? media : pick(1)) })
}
