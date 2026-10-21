import opentype from 'opentype.js';
import type { Warning } from '../expr';

/** Font manifest entry (spec/schema/font-manifest-1.0.json). */
export interface FontFaceDescriptor {
  weight: number;
  style?: 'normal' | 'italic';
  url?: string;
  file?: string;
  sha256?: string;
  format?: 'truetype' | 'opentype';
  collectionIndex?: number;
}

export interface FontDescriptor {
  family: string;
  displayName?: string;
  faces: FontFaceDescriptor[];
  fallback?: string[];
  license?: string;
  builtin?: boolean;
}

export interface FontManifest {
  manifestVersion?: string;
  defaultFamily?: string;
  fonts: FontDescriptor[];
}

export type GlyphCommand =
  | { type: 'M' | 'L'; x: number; y: number }
  | { type: 'Q'; x1: number; y1: number; x: number; y: number }
  | { type: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { type: 'Z' };

export interface LoadedFace {
  family: string;
  weight: number;
  italic: boolean;
  sha256?: string;
  /** Set when `sha256` is the file hash and it differs from the manifest. */
  fingerprintMismatch?: boolean;
  unitsPerEm: number;
  /** hhea ascender (font units). */
  ascender: number;
  /** |hhea descender| (font units). */
  descender: number;
  hasGlyph(cp: number): boolean;
  /** Advance in font units. */
  advance(cp: number): number;
  /** Outline in font units, y up. */
  outline(cp: number): GlyphCommand[];
}

class OpentypeFace implements LoadedFace {
  unitsPerEm: number;
  ascender: number;
  descender: number;
  private gidCache = new Map<number, number>();
  private advCache = new Map<number, number>();
  private pathCache = new Map<number, GlyphCommand[]>();

  constructor(
    public family: string,
    public weight: number,
    public italic: boolean,
    private font: opentype.Font,
    public sha256?: string,
    public fingerprintMismatch = false,
  ) {
    this.unitsPerEm = font.unitsPerEm;
    const hhea = font.tables.hhea as unknown as { ascender: number; descender: number };
    this.ascender = hhea.ascender;
    this.descender = Math.abs(hhea.descender);
  }

  private gid(cp: number): number {
    let g = this.gidCache.get(cp);
    if (g === undefined) {
      g = this.font.charToGlyphIndex(String.fromCodePoint(cp)) ?? 0;
      this.gidCache.set(cp, g);
    }
    return g;
  }

  hasGlyph(cp: number): boolean {
    return this.gid(cp) !== 0;
  }

  advance(cp: number): number {
    let a = this.advCache.get(cp);
    if (a === undefined) {
      a = this.font.glyphs.get(this.gid(cp)).advanceWidth ?? 0;
      this.advCache.set(cp, a);
    }
    return a;
  }

  outline(cp: number): GlyphCommand[] {
    let p = this.pathCache.get(cp);
    if (!p) {
      p = this.font.glyphs.get(this.gid(cp)).path.commands as GlyphCommand[];
      this.pathCache.set(cp, p);
    }
    return p;
  }
}

export function parseFontData(
  data: ArrayBuffer,
  family: string,
  weight: number,
  italic: boolean,
  sha256?: string,
  fingerprintMismatch = false,
): LoadedFace {
  const font = opentype.parse(data);
  return new OpentypeFace(family, weight, italic, font, sha256, fingerprintMismatch);
}

export interface ResolvedFace {
  face: LoadedFace;
  /** Family actually used (after fallback). */
  family: string;
}

/**
 * Registry of loaded faces. Weight matching follows CSS (layout-rules §4.1);
 * missing families fall back to `fallback` → default family.
 */
export class FontRegistry {
  private families = new Map<string, { descriptor?: FontDescriptor; faces: LoadedFace[] }>();
  defaultFamily: string;

  constructor(defaultFamily = 'SourceHanSansSC') {
    this.defaultFamily = defaultFamily;
  }

  addDescriptor(d: FontDescriptor) {
    const entry = this.families.get(d.family) ?? { faces: [] };
    entry.descriptor = d;
    this.families.set(d.family, entry);
  }

  addFace(face: LoadedFace) {
    const entry = this.families.get(face.family) ?? { faces: [] };
    entry.faces = entry.faces.filter((f) => !(f.weight === face.weight && f.italic === face.italic));
    entry.faces.push(face);
    this.families.set(face.family, entry);
  }

  clear() {
    this.families.clear();
  }

  descriptors(): FontDescriptor[] {
    return [...this.families.values()].map((e) => e.descriptor).filter((d): d is FontDescriptor => !!d);
  }

  hasFamily(family: string): boolean {
    return (this.families.get(family)?.faces.length ?? 0) > 0;
  }

  isEmpty(): boolean {
    return ![...this.families.values()].some((e) => e.faces.length > 0);
  }

  fallbackChain(family: string): string[] {
    const chain = [...(this.families.get(family)?.descriptor?.fallback ?? [])];
    if (!chain.includes(this.defaultFamily) && family !== this.defaultFamily) chain.push(this.defaultFamily);
    return chain;
  }

  /** Pick a face by CSS weight matching. Returns null if the family has no loaded faces. */
  matchFace(family: string, weight: number, italic: boolean): LoadedFace | null {
    const faces = this.families.get(family)?.faces ?? [];
    if (!faces.length) return null;
    const styled = faces.filter((f) => f.italic === italic);
    const pool = styled.length ? styled : faces;
    return pickWeight(pool, weight);
  }

  resolve(family: string, weight: number, italic: boolean, warn?: (w: Warning) => void): ResolvedFace | null {
    let usedFamily = family;
    let face = this.matchFace(family, weight, italic);
    if (!face) {
      for (const fb of this.fallbackChain(family)) {
        face = this.matchFace(fb, weight, italic);
        if (face) {
          usedFamily = fb;
          break;
        }
      }
      if (face) warn?.({ code: 'font-fallback', message: `字体 ${family} 不可用，回退到 ${usedFamily}` });
    }
    if (!face) return null;
    if (face.weight !== weight)
      warn?.({ code: 'font-weight-fallback', message: `${usedFamily} 没有字重 ${weight}，使用 ${face.weight}` });
    if (italic && !face.italic)
      warn?.({ code: 'font-style-synthetic', message: `${usedFamily} 没有斜体，使用合成斜体` });
    return { face, family: usedFamily };
  }

  /** Face that has a glyph for cp: primary → fallback list → default font; else primary (.notdef). */
  glyphFace(primary: ResolvedFace, cp: number, weight: number, italic: boolean): { face: LoadedFace; missing: boolean } {
    if (primary.face.hasGlyph(cp)) return { face: primary.face, missing: false };
    for (const fb of this.fallbackChain(primary.family)) {
      const f = this.matchFace(fb, weight, italic);
      if (f && f.hasGlyph(cp)) return { face: f, missing: true };
    }
    return { face: primary.face, missing: true };
  }
}

function pickWeight(faces: LoadedFace[], want: number): LoadedFace {
  const exact = faces.find((f) => f.weight === want);
  if (exact) return exact;
  const lighter = faces.filter((f) => f.weight < want).sort((a, b) => b.weight - a.weight);
  const heavier = faces.filter((f) => f.weight > want).sort((a, b) => a.weight - b.weight);
  if (want === 400 || want === 500) {
    const other = faces.find((f) => f.weight === (want === 400 ? 500 : 400));
    if (other) return other;
    return lighter.filter((f) => f.weight < 400)[0] ?? lighter[0] ?? heavier[0];
  }
  if (want < 400) return lighter[0] ?? heavier[0];
  return heavier[0] ?? lighter[0];
}

export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface FontLoadResult {
  family: string;
  weight: number;
  style: string;
  ok: boolean;
  sha256Mismatch?: boolean;
  /** Fingerprint declared in the manifest. */
  expectedSha256?: string;
  /** Fingerprint of the bytes actually loaded (when verified). */
  actualSha256?: string;
  bytes?: number;
  error?: string;
}

/** Fonts are static TTF/OTF only (FT-12): reject WOFF/WOFF2 and variable fonts. */
export function checkFontFormat(data: ArrayBuffer): string | null {
  const v = new DataView(data);
  if (data.byteLength < 12) return '文件过小，不是字体文件';
  const tag = v.getUint32(0);
  if (tag === 0x774f4646 || tag === 0x774f4632) return '不支持 WOFF/WOFF2，请使用 TTF/OTF（两端指纹需一致）';
  if (tag !== 0x00010000 && tag !== 0x4f54544f && tag !== 0x74727565 && tag !== 0x74746366) return '不是 TTF/OTF 字体文件';
  if (tag === 0x74746366) return null;
  const n = v.getUint16(4);
  for (let i = 0; i < n && 12 + i * 16 + 4 <= data.byteLength; i++) if (v.getUint32(12 + i * 16) === 0x66766172) return '不支持可变字体，请导出静态字重';
  return null;
}

/**
 * Load every face of a manifest into the registry. `fetchFace` returns the font bytes
 * for a face (browser: fetch(url); Node: fs.readFile(file)).
 */
export async function loadManifest(
  registry: FontRegistry,
  manifest: FontManifest,
  fetchFace: (face: FontFaceDescriptor, font: FontDescriptor) => Promise<ArrayBuffer>,
  options: { verifySha256?: boolean; onLoaded?: (r: FontLoadResult) => void } = {},
): Promise<FontLoadResult[]> {
  if (manifest.defaultFamily) registry.defaultFamily = manifest.defaultFamily;
  const results: FontLoadResult[] = [];
  const jobs: Promise<void>[] = [];
  for (const font of manifest.fonts) {
    registry.addDescriptor(font);
    for (const face of font.faces) {
      jobs.push(
        (async () => {
          const r: FontLoadResult = { family: font.family, weight: face.weight, style: face.style ?? 'normal', ok: false, ...(face.sha256 ? { expectedSha256: face.sha256 } : {}) };
          try {
            const data = await fetchFace(face, font);
            r.bytes = data.byteLength;
            const bad = checkFontFormat(data);
            if (bad) throw new Error(bad);
            let sha = face.sha256;
            let mismatch = false;
            if (options.verifySha256 !== false && typeof crypto !== 'undefined' && crypto.subtle) {
              const actual = await sha256Hex(data);
              r.actualSha256 = actual;
              if (face.sha256 && actual !== face.sha256) {
                r.sha256Mismatch = true;
                mismatch = true;
              }
              sha = actual;
            }
            registry.addFace(parseFontData(data, font.family, face.weight, face.style === 'italic', sha, mismatch));
            r.ok = true;
          } catch (e) {
            r.error = e instanceof Error ? e.message : String(e);
          }
          results.push(r);
          options.onLoaded?.(r);
        })(),
      );
    }
  }
  await Promise.all(jobs);
  return results;
}
