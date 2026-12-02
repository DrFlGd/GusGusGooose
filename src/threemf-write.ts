// Writes a minimal standard 3MF: one mesh object, a base-material group of
// colours, and a material index on every triangle. Slicers (Bambu Studio,
// PrusaSlicer, OrcaSlicer) read those as colour regions for multi-filament
// printing. Given paint codes, each triangle also carries the slicers' own
// paint (Bambu/Orca `paint_color`, PrusaSlicer `slic3rpe:mmu_segmentation`),
// which can colour parts of a triangle; the material index is then the
// colour covering most of it. Pure: no Node APIs, so it runs in the browser too.

import type { IndexedMesh } from './stl.ts';

export interface Material {
  name: string;
  /** #rrggbb */
  color: string;
}

const MODEL_OPEN = '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:slic3rpe="http://schemas.slic3r.org/3mf/2017/06">\n';

/** A triangle's slicer paint attributes ('' when it has no paint code). */
const paintAttrs = (code: string | undefined) => (code ? ` paint_color="${code}" slic3rpe:mmu_segmentation="${code}"` : '');

/**
 * `faceMaterial[i]` is the index into `materials` for triangle i (0 = the
 * first material); `paintCodes[i]`, when given, is triangle i's slicer paint
 * code ('' for none). Returns the bytes of a .3mf file.
 */
export function write3mf(mesh: IndexedMesh, materials: Material[], faceMaterial: Uint8Array, name = 'accessory', paintCodes?: string[]): Uint8Array {
  const P = mesh.positions, T = mesh.triangles;
  const parts: string[] = [];
  parts.push('<?xml version="1.0" encoding="UTF-8"?>\n');
  parts.push(MODEL_OPEN);
  parts.push(` <metadata name="Title">${escapeXml(name)}</metadata>\n`);
  parts.push(' <metadata name="Application">Gus Gus Goose fitter</metadata>\n');
  parts.push(' <resources>\n  <basematerials id="1">\n');
  for (const m of materials) parts.push(`   <base name="${escapeXml(m.name)}" displaycolor="${m.color.toUpperCase()}FF" />\n`);
  parts.push('  </basematerials>\n');
  parts.push(`  <object id="2" name="${escapeXml(name)}" type="model" pid="1" pindex="0">\n   <mesh>\n    <vertices>\n`);
  for (let i = 0; i < P.length; i += 3) parts.push(`     <vertex x="${f(P[i])}" y="${f(P[i + 1])}" z="${f(P[i + 2])}" />\n`);
  parts.push('    </vertices>\n    <triangles>\n');
  for (let i = 0; i < T.length; i += 3) {
    const m = faceMaterial[i / 3] ?? 0;
    const paint = paintAttrs(paintCodes?.[i / 3]);
    parts.push(m === 0
      ? `     <triangle v1="${T[i]}" v2="${T[i + 1]}" v3="${T[i + 2]}"${paint} />\n`
      : `     <triangle v1="${T[i]}" v2="${T[i + 1]}" v3="${T[i + 2]}" pid="1" p1="${m}"${paint} />\n`);
  }
  parts.push('    </triangles>\n   </mesh>\n  </object>\n </resources>\n <build>\n  <item objectid="2" />\n </build>\n</model>\n');
  return packageOf(new TextEncoder().encode(parts.join('')));
}

export interface MeshPart {
  name: string;
  mesh: IndexedMesh;
  /** index into `materials`: the whole part is this one colour */
  material: number;
  /** per-triangle materials, for a painted part; triangles of the part's own `material` are left plain */
  faceMaterial?: Uint8Array;
  /** per-triangle slicer paint codes, as for `write3mf` */
  paintCodes?: string[];
}

/**
 * A 3MF of one object made of several parts, each a mesh of one material
 * (what `splitByMaterial` makes). Slicers that read components as parts of an
 * object (Bambu Studio, PrusaSlicer, OrcaSlicer) load it as one object with a
 * part per colour, already aligned. With `separate`, each part is an object
 * of its own in the build instead.
 */
export function write3mfParts(parts: MeshPart[], materials: Material[], name = 'accessory', separate = false): Uint8Array {
  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>\n');
  out.push(MODEL_OPEN);
  out.push(` <metadata name="Title">${escapeXml(name)}</metadata>\n`);
  out.push(' <metadata name="Application">Gus Gus Goose fitter</metadata>\n');
  out.push(' <resources>\n  <basematerials id="1">\n');
  for (const m of materials) out.push(`   <base name="${escapeXml(m.name)}" displaycolor="${m.color.toUpperCase()}FF" />\n`);
  out.push('  </basematerials>\n');
  parts.forEach((part, i) => {
    const P = part.mesh.positions, T = part.mesh.triangles;
    out.push(`  <object id="${i + 2}" name="${escapeXml(part.name)}" type="model" pid="1" pindex="${part.material}">\n   <mesh>\n    <vertices>\n`);
    for (let k = 0; k < P.length; k += 3) out.push(`     <vertex x="${f(P[k])}" y="${f(P[k + 1])}" z="${f(P[k + 2])}" />\n`);
    out.push('    </vertices>\n    <triangles>\n');
    for (let k = 0; k < T.length; k += 3) {
      const m = part.faceMaterial?.[k / 3];
      const paint = paintAttrs(part.paintCodes?.[k / 3]);
      out.push(m === undefined || m === part.material
        ? `     <triangle v1="${T[k]}" v2="${T[k + 1]}" v3="${T[k + 2]}"${paint} />\n`
        : `     <triangle v1="${T[k]}" v2="${T[k + 1]}" v3="${T[k + 2]}" pid="1" p1="${m}"${paint} />\n`);
    }
    out.push('    </triangles>\n   </mesh>\n  </object>\n');
  });
  if (separate) {
    // objects of their own, each placed where it is: the halves of a split garment, to turn and arrange one by one
    out.push(' </resources>\n <build>\n');
    parts.forEach((_, i) => out.push(`  <item objectid="${i + 2}" />\n`));
    out.push(' </build>\n</model>\n');
    return packageOf(new TextEncoder().encode(out.join('')));
  }
  const whole = parts.length + 2;
  out.push(`  <object id="${whole}" name="${escapeXml(name)}" type="model">\n   <components>\n`);
  parts.forEach((_, i) => out.push(`    <component objectid="${i + 2}" />\n`));
  out.push(`   </components>\n  </object>\n </resources>\n <build>\n  <item objectid="${whole}" />\n </build>\n</model>\n`);
  return packageOf(new TextEncoder().encode(out.join('')));
}

/** The 3MF package (zip) around one model file. */
function packageOf(model: Uint8Array): Uint8Array {
  const contentTypes = new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />\n <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />\n</Types>\n');
  const rels = new TextEncoder().encode('<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />\n</Relationships>\n');
  return zipStore([
    ['[Content_Types].xml', contentTypes],
    ['_rels/.rels', rels],
    ['3D/3dmodel.model', model],
  ]);
}

const f = (n: number) => (Math.round(n * 10000) / 10000).toString();
const escapeXml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

/** A zip archive with every entry stored uncompressed. */
export function zipStore(entries: [string, Uint8Array][]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [], centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0, true); lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true); lv.setUint16(12, 0x21, true); // time/date: fixed
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true); lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0, true); cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true); cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true); cv.setUint16(30, 0, true); cv.setUint16(32, 0, true); cv.setUint16(34, 0, true); cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true); cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(4, 0, true); ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true); ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true); ev.setUint16(20, 0, true);
  const total = offset + centralSize + 22;
  const out = new Uint8Array(total);
  let o = 0;
  for (const b of [...locals, ...centrals, end]) { out.set(b, o); o += b.length; }
  return out;
}

let table: Uint32Array | null = null;
function crc32(data: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export interface BuildObject {
  name: string;
  /** the object's parts, each one colour; a slicer loads them as parts of one object */
  parts: MeshPart[];
}

/**
 * A 3MF of several objects on one plate, each made of coloured parts (as
 * `write3mfParts`), placed where their meshes already are. For a print
 * project: the goose body with its legs and base as one object, loose parts
 * (beak, keys, eyes) as their own.
 */
export function write3mfBuild(objects: BuildObject[], materials: Material[], name = 'goose'): Uint8Array {
  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>\n');
  out.push(MODEL_OPEN);
  out.push(` <metadata name="Title">${escapeXml(name)}</metadata>\n`);
  out.push(' <metadata name="Application">Gus Gus Goose fitter</metadata>\n');
  out.push(' <resources>\n  <basematerials id="1">\n');
  for (const m of materials) out.push(`   <base name="${escapeXml(m.name)}" displaycolor="${m.color.toUpperCase()}FF" />\n`);
  out.push('  </basematerials>\n');
  let id = 1;
  const items: number[] = [];
  for (const object of objects) {
    const partIds: number[] = [];
    for (const part of object.parts) {
      const P = part.mesh.positions, T = part.mesh.triangles;
      id++; partIds.push(id);
      out.push(`  <object id="${id}" name="${escapeXml(part.name)}" type="model" pid="1" pindex="${part.material}">\n   <mesh>\n    <vertices>\n`);
      for (let k = 0; k < P.length; k += 3) out.push(`     <vertex x="${f(P[k])}" y="${f(P[k + 1])}" z="${f(P[k + 2])}" />\n`);
      out.push('    </vertices>\n    <triangles>\n');
      for (let k = 0; k < T.length; k += 3) {
        const m = part.faceMaterial?.[k / 3];
        const paint = paintAttrs(part.paintCodes?.[k / 3]);
        out.push(m === undefined || m === part.material
          ? `     <triangle v1="${T[k]}" v2="${T[k + 1]}" v3="${T[k + 2]}"${paint} />\n`
          : `     <triangle v1="${T[k]}" v2="${T[k + 1]}" v3="${T[k + 2]}" pid="1" p1="${m}"${paint} />\n`);
      }
      out.push('    </triangles>\n   </mesh>\n  </object>\n');
    }
    if (partIds.length === 1) { items.push(partIds[0]); continue; }
    id++; items.push(id);
    out.push(`  <object id="${id}" name="${escapeXml(object.name)}" type="model">\n   <components>\n`);
    for (const p of partIds) out.push(`    <component objectid="${p}" />\n`);
    out.push('   </components>\n  </object>\n');
  }
  out.push(' </resources>\n <build>\n');
  for (const i of items) out.push(`  <item objectid="${i}" />\n`);
  out.push(' </build>\n</model>\n');
  return packageOf(new TextEncoder().encode(out.join('')));
}
