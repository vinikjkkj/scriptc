/* Blob and File for a program without @types/node (scriptc-node-fallback.d.ts's arrangement). Kept in a file of their own
 * because `Blob` and `File` are names programs declare for themselves: a script file's own global declaration of either leaves
 * this file out of the program. */
/* Blob and File: the runtime's classes carry every member, so both types lower to the checked-dynamic tree. */
interface Blob {
  readonly size: number;
  readonly type: string;
  readonly [Symbol.toStringTag]: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  bytes(): Promise<Uint8Array>;
  text(): Promise<string>;
  slice(start?: number, end?: number, contentType?: string): Blob;
  stream(): any;
}
declare var Blob: {
  new (parts?: readonly unknown[], options?: { type?: string; endings?: string }): Blob;
  readonly prototype: Blob;
};
interface File extends Blob {
  readonly name: string;
  readonly lastModified: number;
}
declare var File: {
  new (parts: readonly unknown[], name: string, options?: { type?: string; endings?: string; lastModified?: number }): File;
  readonly prototype: File;
};

declare module "buffer" {
  export const Blob: typeof globalThis.Blob;
  export const File: typeof globalThis.File;
}
