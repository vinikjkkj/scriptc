// A queue of concurrency 8 over arrows that return the handler's promise never runs more than 8 tasks.
type Task<T> = () => Promise<T>

interface QueueItem {
    readonly task: Task<unknown>
    readonly resolve: (value: unknown) => void
    readonly reject: (error: unknown) => void
}

class BoundedTaskQueueFullError extends Error {
    public readonly code = 'BOUNDED_TASK_QUEUE_FULL'

    public constructor(message = 'queue is full') {
        super(message)
        this.name = 'BoundedTaskQueueFullError'
    }
}

class BoundedTaskQueue {
    private readonly maxQueueSize: number
    private readonly maxConcurrency: number
    private readonly queue: Array<QueueItem>
    private head: number
    private running: number

    public constructor(maxQueueSize = 256, maxConcurrency = 1) {
        if (maxQueueSize <= 0) {
            throw new Error('maxQueueSize must be > 0')
        }
        if (maxConcurrency <= 0) {
            throw new Error('maxConcurrency must be > 0')
        }

        this.maxQueueSize = maxQueueSize
        this.maxConcurrency = maxConcurrency
        this.queue = []
        this.head = 0
        this.running = 0
    }

    private readonly settleTask = (): void => {
        this.running--
        if (this.head >= 1024 && this.head * 2 >= this.queue.length) {
            const remaining = this.queue.length - this.head
            this.queue.copyWithin(0, this.head)
            this.queue.length = remaining
            this.head = 0
        }
        this.drain()
    }

    public enqueue<T>(task: Task<T>): Promise<T> {
        if (this.pending() >= this.maxQueueSize) {
            return Promise.reject(new BoundedTaskQueueFullError())
        }

        return new Promise<T>((resolve, reject) => {
            this.queue.push({
                task: task,
                resolve: resolve as (value: unknown) => void,
                reject
            })
            this.drain()
        })
    }

    public pending(): number {
        return this.queue.length - this.head
    }

    public inFlight(): number {
        return this.running
    }

    private drain(): void {
        while (this.running < this.maxConcurrency && this.head < this.queue.length) {
            const item = this.queue[this.head]
            this.queue[this.head] = null as unknown as QueueItem
            this.head++
            this.running++
            void item.task().then(item.resolve, item.reject).finally(this.settleTask)
        }
    }
}
let active = 0, max = 0, done = 0
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
class Transport {
    async dispatch(n: number, onNode: (node: number) => Promise<void> | void): Promise<void> {
        await onNode(n)
    }
}
class Client {
    private readonly t = new Transport()
    async work(n: number): Promise<void> {
        active++
        if (active > max) max = active
        await sleep(2)
        await sleep(2)
        active--
        done++
    }
    async handleIncomingFrame(n: number): Promise<void> {
        try {
            await this.t.dispatch(n, async (node) => this.work(node))
        } catch (error) {
            console.log('err')
        }
    }
}
type Handler = (frame: number) => Promise<void>
class Comms {
    private handler: Handler | null = null
    private readonly queue = new BoundedTaskQueue(4096, 8)
    start(h: Handler): void { this.handler = h }
    private async onFrame(n: number): Promise<void> {
        if (!this.handler) return
        try {
            await this.handler(n)
        } catch (error) {
            console.log('err')
        }
    }
    schedule(n: number): void {
        void this.queue.enqueue(() => this.onFrame(n)).catch(() => console.log('full'))
    }
}
const client = new Client()
const comms = new Comms()
const connect = (frameHandler: (frame: number) => Promise<void>): void => comms.start(async (frame) => frameHandler(frame))
connect((frame) => client.handleIncomingFrame(frame))
for (let i = 0; i < 100; i++) comms.schedule(i)
setTimeout(() => console.log('max', max, 'done', done), 500)
