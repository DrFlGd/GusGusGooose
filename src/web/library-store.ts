// Where saved builds live. On the desktop (Tauri) each build is a folder of
// plain files in the app's data folder, written by the Rust side; in the
// browser the same files go into IndexedDB, so the web version keeps a
// library too (per browser, and lost if the site's data is cleared).

/** A build as the library lists it; the heavy parts are separate files. */
export interface BuildMeta {
  version: 1;
  id: string;
  name: string;
  description: string;
  tags: string[];
  /** the collection's id ('' when it is in none) */
  collection: string;
  /** what was made: an accessory from a model, one from a picture, or a garment */
  kind: 'model' | 'picture' | 'garment';
  /** the character it was made for ('goose' when absent, as builds saved before the otter) */
  character?: string;
  /** the position on the character (head, left_wing, chest, neck…), '' for a garment */
  point: string;
  /** the file it was made from, as loaded ('' for a shirt made from nothing) */
  sourceName: string;
  created: number;
  updated: number;
  /** whether a fitted, painted part was saved with it */
  fitted: boolean;
  faces?: number;
  colours?: { name: string; color: string }[];
  /** the files kept in its folder */
  files: string[];
  /** earlier saves of this build, oldest first; each one's files are under history/<at>/ in its folder */
  history?: BuildVersion[];
  /** the build this one was saved from as a variant (Save as new, or Duplicate) */
  origin?: { id: string; name: string };
}

/** An earlier save of a build: what it was then, and its files (state, part, paint, thumbnail; the source when it changed since). */
export interface BuildVersion {
  /** when it was saved (its `updated` then), which also names its folder */
  at: number;
  point: string;
  fitted: boolean;
  faces?: number;
  colours?: { name: string; color: string }[];
  /** file names as the build had them; each is kept as history/<at>/<name> */
  files: string[];
}

/** How many earlier saves a build keeps; older ones are dropped as new ones come. */
export const HISTORY_LIMIT = 20;
/** Where a version's copy of a build file is kept, inside the build's folder. */
export const historyPath = (at: number, name: string) => `history/${at}/${name}`;

/**
 * A build saved over: its present files become the newest version in its
 * history. `read` gives the present files; the source is kept with the
 * version only when the new save does not keep the same one. Returns the new
 * history, the files to write for it, and the folders of versions dropped
 * past the limit.
 */
export async function pushVersion(
  prev: BuildMeta,
  nextFiles: string[],
  read: (name: string) => Promise<Uint8Array | null>,
  limit = HISTORY_LIMIT,
): Promise<{ history: BuildVersion[]; files: Record<string, Uint8Array>; dropped: string[] }> {
  const files: Record<string, Uint8Array> = {};
  const kept: string[] = [];
  for (const f of prev.files) {
    if (f.startsWith('source-') && nextFiles.includes(f)) continue; // shared with the build itself
    const b = await read(f);
    if (!b) continue;
    files[historyPath(prev.updated, f)] = b;
    kept.push(f);
  }
  const history = [...(prev.history ?? []), { at: prev.updated, point: prev.point, fitted: prev.fitted, faces: prev.faces, colours: prev.colours, files: kept }];
  const dropped = history.splice(0, Math.max(0, history.length - limit)).map((v) => `history/${v.at}`);
  return { history, files, dropped };
}

/** A holiday or a category that builds are filed under. */
export interface Collection {
  id: string;
  name: string;
  group: 'holiday' | 'category';
}

export const DEFAULT_COLLECTIONS: Collection[] = [
  { id: 'new-year', name: 'New Year', group: 'holiday' },
  { id: 'valentines', name: "Valentine's Day", group: 'holiday' },
  { id: 'st-patricks', name: "St. Patrick's Day", group: 'holiday' },
  { id: 'easter', name: 'Easter', group: 'holiday' },
  { id: 'fourth-of-july', name: 'Fourth of July', group: 'holiday' },
  { id: 'halloween', name: 'Halloween', group: 'holiday' },
  { id: 'thanksgiving', name: 'Thanksgiving', group: 'holiday' },
  { id: 'christmas', name: 'Christmas', group: 'holiday' },
  { id: 'birthday', name: 'Birthday', group: 'category' },
  { id: 'hats', name: 'Hats', group: 'category' },
  { id: 'clothing', name: 'Clothing', group: 'category' },
  { id: 'everyday', name: 'Everyday', group: 'category' },
];

export const KIND_WORDS: Record<BuildMeta['kind'], string> = { model: 'Model', picture: 'Picture', garment: 'Garment' };
export const pointWords = (p: string) => (p ? p.replace('_', ' ') : '');

/** Tags typed as "santa, red hat" → ['santa', 'red hat'], without repeats (ignoring case). */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const t of text.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)) {
    if (!out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t.slice(0, 40));
  }
  return out;
}

/** Whether a build matches a search: every word somewhere in its name, description, tags, collection or source. */
export function matches(m: BuildMeta, query: string, collectionName = ''): boolean {
  const hay = [m.name, m.description, m.tags.join(' '), collectionName, m.sourceName, pointWords(m.point), KIND_WORDS[m.kind]].join(' ').toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

export interface LibraryStore {
  /** 'desktop' when the files are in a folder, 'browser' when in IndexedDB */
  readonly kind: 'desktop' | 'browser';
  /** where the library is, in words */
  where(): Promise<string>;
  list(): Promise<BuildMeta[]>;
  read(id: string, name: string): Promise<Uint8Array | null>;
  /** writes the build's files, then its meta (so a listed build always has its files) */
  save(meta: BuildMeta, files: Record<string, Uint8Array>): Promise<void>;
  remove(id: string): Promise<void>;
  /** removes one file or folder inside a build's folder ('history/123', 'source-old.stl') */
  removePath(id: string, path: string): Promise<void>;
  collections(): Promise<Collection[]>;
  setCollections(list: Collection[]): Promise<void>;
}

const enc = new TextEncoder(), dec = new TextDecoder();
export const jsonBytes = (v: unknown) => enc.encode(JSON.stringify(v));
export const bytesJson = <T>(b: Uint8Array): T => JSON.parse(dec.decode(b)) as T;

/** A new build id: time first, so folders sort by age, plus a random tail. */
export function newId(): string {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${Date.now().toString(36)}-${rand}`;
}

/** A library file name: letters, digits, dot, dash, underscore (what the desktop side accepts). */
export const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 100) || 'file';

/** True inside the Tauri desktop app. */
export const isDesktop = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// ---------- desktop: files in <app data>/library via the Rust commands ----------
class DesktopStore implements LibraryStore {
  readonly kind = 'desktop' as const;
  private core = import('@tauri-apps/api/core');
  private async invoke<T>(cmd: string, args?: Record<string, unknown> | Uint8Array, headers?: Record<string, string>): Promise<T> {
    const { invoke } = await this.core;
    return invoke<T>(cmd, args, headers ? { headers } : undefined);
  }
  where() { return this.invoke<string>('library_dir'); }
  async list() {
    const all = await this.invoke<BuildMeta[]>('library_list');
    return all.filter((m) => m && typeof m.id === 'string');
  }
  async read(id: string, name: string) {
    try {
      const r = await this.invoke<ArrayBuffer | number[]>('library_read', { path: `${id}/${name}` });
      return r instanceof ArrayBuffer ? new Uint8Array(r) : Uint8Array.from(r);
    } catch { return null; }
  }
  private write(path: string, bytes: Uint8Array) { return this.invoke<void>('library_write', bytes, { 'x-path': path }); }
  async save(meta: BuildMeta, files: Record<string, Uint8Array>) {
    for (const [name, bytes] of Object.entries(files)) await this.write(`${meta.id}/${name}`, bytes);
    await this.write(`${meta.id}/meta.json`, jsonBytes(meta));
  }
  remove(id: string) { return this.invoke<void>('library_remove', { path: id }); }
  async removePath(id: string, path: string) { await this.invoke<void>('library_remove', { path: `${id}/${path}` }).catch(() => {}); }
  async collections() {
    try {
      const r = await this.invoke<ArrayBuffer | number[]>('library_read', { path: 'collections.json' });
      const list = bytesJson<Collection[]>(r instanceof ArrayBuffer ? new Uint8Array(r) : Uint8Array.from(r));
      return Array.isArray(list) ? list : DEFAULT_COLLECTIONS.map((c) => ({ ...c }));
    } catch { return DEFAULT_COLLECTIONS.map((c) => ({ ...c })); }
  }
  setCollections(list: Collection[]) { return this.write('collections.json', jsonBytes(list)); }
}

// ---------- browser: IndexedDB ----------
class BrowserStore implements LibraryStore {
  readonly kind = 'browser' as const;
  private db: Promise<IDBDatabase> | null = null;
  private open(): Promise<IDBDatabase> {
    return (this.db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open('gusgus-library', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('meta', { keyPath: 'id' });
        db.createObjectStore('files');
        db.createObjectStore('kv');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('the browser would not open its storage'));
    }));
  }
  private async tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const t = db.transaction(stores, mode);
      const req = fn(t);
      let out: T;
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => resolve(out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error ?? new Error('storage full or blocked'));
    });
  }
  async where() { return 'this browser (IndexedDB)'; }
  list() { return this.tx<BuildMeta[]>(['meta'], 'readonly', (t) => t.objectStore('meta').getAll()); }
  async read(id: string, name: string) {
    const v = await this.tx<ArrayBuffer | Uint8Array | undefined>(['files'], 'readonly', (t) => t.objectStore('files').get(`${id}/${name}`));
    return v ? new Uint8Array(v instanceof Uint8Array ? v.slice().buffer : v) : null;
  }
  async save(meta: BuildMeta, files: Record<string, Uint8Array>) {
    await this.tx(['meta', 'files'], 'readwrite', (t) => {
      const fs = t.objectStore('files');
      for (const [name, bytes] of Object.entries(files)) fs.put(bytes.slice().buffer, `${meta.id}/${name}`);
      t.objectStore('meta').put(meta);
    });
  }
  async remove(id: string) {
    await this.tx(['meta', 'files'], 'readwrite', (t) => {
      t.objectStore('meta').delete(id);
      t.objectStore('files').delete(IDBKeyRange.bound(`${id}/`, `${id}/￿`));
    });
  }
  async removePath(id: string, path: string) {
    await this.tx(['files'], 'readwrite', (t) => {
      const fs = t.objectStore('files');
      fs.delete(`${id}/${path}`);
      fs.delete(IDBKeyRange.bound(`${id}/${path}/`, `${id}/${path}/\uffff`));
    });
  }
  async collections() {
    const v = await this.tx<Collection[] | undefined>(['kv'], 'readonly', (t) => t.objectStore('kv').get('collections'));
    return Array.isArray(v) ? v : DEFAULT_COLLECTIONS.map((c) => ({ ...c }));
  }
  async setCollections(list: Collection[]) {
    await this.tx(['kv'], 'readwrite', (t) => { t.objectStore('kv').put(list, 'collections'); });
  }
}

let store: LibraryStore | null = null;
export function libraryStore(): LibraryStore {
  return (store ??= isDesktop() ? new DesktopStore() : new BrowserStore());
}

/**
 * Saves an export: on the desktop through a Save dialog (true when saved,
 * false when cancelled), in the browser as a download.
 */
export async function saveExport(name: string, bytes: Uint8Array): Promise<boolean> {
  if (isDesktop()) {
    const { invoke } = await import('@tauri-apps/api/core');
    const ascii = name.replace(/[^\x20-\x7e]+/g, '_');
    return (await invoke<string | null>('export_file', bytes, { headers: { 'x-name': ascii } })) !== null;
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/**
 * Saves several exports that belong together (the two halves of a split garment). In the browser each is a download,
 * all started at once. On the desktop there is one Save dialog, for the first: the others are written beside it, under
 * the names they would have had, or the same change of name when the first was given another. Gives the names saved,
 * or null when the dialog was cancelled.
 */
export async function saveExports(files: [string, Uint8Array][]): Promise<string[] | null> {
  if (!files.length) return [];
  if (!isDesktop()) {
    for (const [name, bytes] of files) await saveExport(name, bytes); // no wait between them: nothing above awaits anything
    return files.map((f) => f[0]);
  }
  const { invoke } = await import('@tauri-apps/api/core');
  const ascii = (name: string) => name.replace(/[^\x20-\x7e]+/g, '_');
  const [first, ...rest] = files;
  const path = await invoke<string | null>('export_file', first[1], { headers: { 'x-name': ascii(first[0]) } });
  if (path === null) return null;
  const picked = path.split(/[\\/]/).pop() ?? first[0];
  const names = siblingNames(first[0], picked, rest.map((f) => f[0]));
  const saved = [path];
  for (const [i, [, bytes]] of rest.entries()) saved.push(await invoke<string>('export_beside', bytes, { headers: { 'x-name': ascii(names[i]) } }));
  return saved;
}
/**
 * The names of the files that go beside a first one saved as `picked` when `offered` was offered: unchanged when the
 * name was kept; else the same change, made to the part of the name they share with the first (shirt.a.stl saved as
 * red.a.stl puts shirt.b.stl at red.b.stl; saved as red.stl, at red.b.stl too).
 */
export function siblingNames(offered: string, picked: string, others: string[]): string[] {
  if (picked === offered || !others.length) return others;
  let n = 0;
  while (n < offered.length && others.every((o) => o[n] === offered[n])) n++;
  const tail = offered.slice(n); // what tells the first apart: "a.stl"
  const ext = offered.includes('.') ? offered.slice(offered.lastIndexOf('.')) : '';
  const stem = picked.endsWith(tail) ? picked.slice(0, picked.length - tail.length) : `${ext && picked.toLowerCase().endsWith(ext.toLowerCase()) ? picked.slice(0, picked.length - ext.length) : picked}.`;
  return others.map((o) => stem + o.slice(n));
}

// ---------- desktop only: where the library is, and moving it ----------
export interface LibraryInfo { path: string; defaultPath: string; portable: boolean; custom: boolean; builds: number }
async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}
export const libraryInfo = () => call<LibraryInfo>('library_info');
/** The system's folder dialog; null when cancelled. */
export const pickLibraryFolder = () => call<string | null>('library_pick_folder');
/** Uses `path` (null: the default next to the app) as the library, moving the builds there when `moveBuilds`. */
export const setLibraryFolder = (path: string | null, moveBuilds: boolean) => call<{ moved: number; skipped: number }>('library_set_dir', { path, moveBuilds });
export const openLibraryFolder = () => call<void>('library_open_folder');
