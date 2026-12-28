export type AbName = 'one' | 'two'
export interface AbEntry {
  readonly code: number
  readonly name: string
}
export declare const AB: Readonly<Record<AbName, AbEntry>>
export declare const MODE: { readonly OFF: 0; readonly ON: 1 }
export type Mode = (typeof MODE)[keyof typeof MODE]
export declare function describe(entry: AbEntry): string
