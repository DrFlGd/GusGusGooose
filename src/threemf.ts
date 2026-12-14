// Node entry point for 3MF reading: unzips in Node (no system `unzip`, which
// a Windows runner may not have) and hands the model files to the pure parser
// in threemf-parse.ts. Re-exports the parser's types and transform helpers so
// existing imports keep working.

import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { partsFromFiles, type Part } from './threemf-parse.ts';

export { IDENTITY, applyXf, compose, invert, partsFromFiles, parse3mf, transformMesh } from './threemf-parse.ts';
export type { Part, Xf } from './threemf-parse.ts';

export function read3mf(path: string): Part[] {
  const files = new Map<string, string>();
  for (const [name, data] of unzipSync(readFileSync(path))) {
    if (!name.endsWith('.model') && !name.endsWith('_settings.config')) continue;
    files.set('/' + name.replace(/\\/g, '/').replace(/^\//, ''), new TextDecoder().decode(data));
  }
  try { return partsFromFiles(files); }
  catch (e) { throw new Error(`${path}: ${(e as Error).message}`); }
}

/** The files of a zip archive (stored or deflated entries), by their names. */
export function unzipSync(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('not a zip file');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out = new Map<string, Uint8Array>();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('broken zip directory');
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true), extraLen = view.getUint16(at + 30, true), commentLen = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const raw = zip.subarray(from, from + size);
    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, new Uint8Array(inflateRawSync(raw)));
    else throw new Error(`${name}: zip method ${method} is not supported`);
  }
  return out;
}
