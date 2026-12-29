// ladder-plant.mjs <bench-dir> (LAB, after ladder-pace): a counted loop in the message handler, off unless LAB_PLANT is set; the ledger's positive control
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const p = join(process.argv[2], 'messaging.bench.ts')
const s = readFileSync(p, 'utf8')
const from = "if (got !== null) got() })"
if (s.split(from).length !== 2 || !s.includes("client.on('message', (e) => { ")) { console.error('ladder-plant: pattern'); process.exit(6) }
writeFileSync(p, s.replace("client.on('message', (e) => { ", () => `function labPlant(n: number): number { let x = 0; for (let i = 0; i < n; i++) x = (x + i * 31) % 1000003; return x }
        const plant = Number(process.env.LAB_PLANT || '0')
        client.on('message', (e) => { if (plant > 0 && labPlant(plant) < 0) console.log('plant'); `))
console.log('ladder-plant: applied')
