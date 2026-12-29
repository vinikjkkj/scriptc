// ladder-plant.mjs <bench-dir> (LAB, backlogcore): positive control of the ledger. A function that burns LAB_BUSY loop turns for every message received.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const file = join(process.argv[2], 'messaging.bench.ts')
const s = readFileSync(file, 'utf8')
const from = "        client.on('message', (e) => { if (process.env.LAB_PARITY === '1')"
if (s.split(from).length !== 2) { console.error('ladder-plant: pattern'); process.exit(6) }
const code = `        const labTurns = Number(process.env.LAB_BUSY || '0')
        let labSink = 1
        function labBusyPlant(): void { for (let i = 0; i < labTurns; i += 1) labSink = (labSink * 31 + i) % 1000003 }
`
writeFileSync(file, s.replace(from, () => code + "        client.on('message', (e) => { labBusyPlant(); if (labSink < 0) console.log(labSink); if (process.env.LAB_PARITY === '1')"))
console.log('ladder-plant: applied')
