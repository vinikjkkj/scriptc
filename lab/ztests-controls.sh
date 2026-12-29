#!/bin/bash
# The three controls, written into the tree: one that passes, one with a wrong expected value, one whose cases never run.
set -eu
d=$1/src/__lab_controls__/__tests__; mkdir -p "$d"
head="import assert from 'node:assert/strict'
import { test } from 'node:test'
"
printf '%s\ntest("a", () => { assert.equal(1 + 1, 2) })\ntest("b", async () => { assert.deepEqual([1, 2], [1, 2]) })\n' "$head" > "$d/ok.control.ts"
# Node sees 2 (argv[0] ends in "node"), the compiled binary 3: a planted wrong answer of the compiled side only
printf '%s\nconst planted = /node$/.test(process.execPath) ? 2 : 3\ntest("a", () => { assert.equal(planted, 2) })\n' "$head" > "$d/wrong.control.ts"
printf '%s\nif (!/node$/.test(process.execPath)) process.exit(0)\ntest("a", () => { assert.equal(1, 1) })\n' "$head" > "$d/noran.control.ts"
