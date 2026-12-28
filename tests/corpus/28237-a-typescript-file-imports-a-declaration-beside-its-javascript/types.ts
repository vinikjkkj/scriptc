import type { AbEntry, Mode } from './spec'

export function line(entry: AbEntry, mode: Mode): string {
  return mode === 1 ? entry.name : '-'
}
