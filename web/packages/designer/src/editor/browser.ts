import { assertStoredImageDataUrl, decodeImage, FontRegistry, ImageDecodeError, loadFace, MAX_DATA_URL_CHARS, MAX_IMAGE_BYTES, sniffImage, transcodeJpegToPng, type FontDescriptor, type FontFaceDescriptor, type FontLoadResult, type FontManifest, type GrayImage, type ImageMime, type PageMask } from '@labelkit/core';
import type { DesignerOptions } from '../types';
import type { Editor } from './editor';

/** Decode an image URL (http, data:, blob:) into white-composited gray pixels. */
export async function loadImageGray(src: string): Promise<GrayImage> {
  const res = await fetch(src);
  if (!res.ok) throw new Error(`图片加载失败：HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new ImageDecodeError(`图片超过 ${MAX_IMAGE_BYTES / (1024 * 1024)} MB 上限`);
  return decodeImage(bytes);
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) s += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(s);
}

/** Read an uploaded file, sniff the real type, and reject anything that is not a decodable image within the size cap. */
export async function readImageAsset(file: File): Promise<{ mime: ImageMime; data: string; name: string; width: number; height: number }> {
  if (file.size > MAX_IMAGE_BYTES) throw new ImageDecodeError(`图片超过 ${MAX_IMAGE_BYTES / (1024 * 1024)} MB 上限`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = sniffImage(bytes);
  if (!mime) throw new ImageDecodeError('只支持 PNG、JPEG、GIF、WebP 图片');
  if (mime === 'image/jpeg') {
    const png = transcodeJpegToPng(bytes);
    const data = `data:image/png;base64,${bytesToBase64(png.bytes)}`;
    assertStoredImageDataUrl(data);
    const stem = file.name.replace(/\.jpe?g$/i, '') || 'image';
    return { mime: 'image/png', data, name: stem.toLowerCase().endsWith('.png') ? stem : `${stem}.png`, width: png.width, height: png.height };
  }
  const data = `data:${mime};base64,${bytesToBase64(bytes)}`;
  if (data.length > MAX_DATA_URL_CHARS) throw new ImageDecodeError('图片文件太大', 'image-too-large');
  const img = await decodeImage(bytes);
  return { mime, data, name: file.name, width: img.width, height: img.height };
}

function manifestFrom(opt: NonNullable<DesignerOptions['fonts']>['manifest']): FontManifest | null {
  if (!opt) return null;
  if (Array.isArray(opt)) return { fonts: opt as FontDescriptor[] };
  return opt;
}

/**
 * Load the font manifest (same file as the Go side).
 * The default family's regular face is fetched alone, so the other weights do not
 * share its bandwidth. They start after that request succeeds or fails. If it has
 * not returned within `fontRegularHeadStartMs`, they start anyway. The editor
 * becomes ready when the regular face is usable; later faces redraw the canvas
 * as they arrive. A superseded `setFonts` drops late results.
 */
export async function loadEditorFonts(editor: Editor): Promise<void> {
  const gen = editor.fontGeneration;
  const current = () => gen === editor.fontGeneration;
  const fo = editor.options.fonts ?? {};
  let manifest = manifestFrom(fo.manifest);
  const docBase = typeof document !== 'undefined' ? document.baseURI : 'http://localhost/';
  editor.fontState.status = 'loading';
  editor.fontState.message = '正在加载字体…';
  try {
    if (!manifest && fo.manifestUrl) {
      const res = await fetch(new URL(fo.manifestUrl, docBase).href);
      if (!res.ok) throw new Error(`字体清单加载失败：HTTP ${res.status}`);
      manifest = (await res.json()) as FontManifest;
    }
    if (!current()) return;
    if (!manifest) {
      editor.fonts.replaceWith(new FontRegistry());
      editor.fontState.status = 'error';
      editor.fontState.message = '未配置字体清单（fonts.manifest / fonts.manifestUrl），文字无法渲染';
      return;
    }
    if (fo.defaultFamily) manifest = { ...manifest, defaultFamily: fo.defaultFamily };
    const base = new URL(fo.baseUrl ?? '.', docBase).href;
    const faceUrl = (face: FontFaceDescriptor) => {
      const url = face.url ?? face.file;
      return url ? new URL(url, base).href : undefined;
    };
    const def = manifest.defaultFamily || editor.fonts.defaultFamily;
    editor.fonts.clear();
    editor.fonts.defaultFamily = def;
    for (const font of manifest.fonts) editor.fonts.addDescriptor(font);
    const jobs = manifest.fonts.flatMap((font) => font.faces.map((face) => ({ font, face })));
    editor.fontFaces.value = jobs.map(({ font, face }) => ({
      family: font.family,
      weight: face.weight,
      style: face.style ?? 'normal',
      url: faceUrl(face),
      status: 'loading' as const,
      ...(face.sha256 ? { expectedSha256: face.sha256 } : {}),
    }));
    const scratch = new FontRegistry(def);
    const verify = fo.verify !== false;
    const fetchFace = async (face: FontFaceDescriptor) => {
      const url = faceUrl(face);
      if (!url) throw new Error('字体文件缺少 url');
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.arrayBuffer();
    };
    // Face updates share one reactive array. Publish them one at a time so two
    // responses finishing together cannot overwrite each other's status.
    let publish = Promise.resolve();
    const exclusive = <T>(fn: () => T): Promise<T> => {
      const run = publish.then(fn, fn);
      publish = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    };
    const apply = async (font: FontDescriptor, face: FontFaceDescriptor): Promise<FontLoadResult> => {
      const r = await loadFace(scratch, font, face, fetchFace, { verifySha256: verify });
      if (!current()) return r;
      return exclusive(() => {
        if (!current()) return r;
        editor.fontFaces.value = editor.fontFaces.value.map((f) =>
          f.family === r.family && f.weight === r.weight && f.style === r.style
            ? { ...f, status: !r.ok ? 'failed' : r.sha256Mismatch ? 'mismatch' : 'ok', actualSha256: r.actualSha256, bytes: r.bytes, error: r.error }
            : f,
        );
        if (r.ok) {
          const loaded = scratch.matchFace(r.family, r.weight, r.style === 'italic');
          if (loaded && loaded.weight === r.weight && loaded.italic === (r.style === 'italic')) editor.fonts.addFace(loaded);
        }
        const row = editor.fontFaces.value.find((f) => f.family === r.family && f.weight === r.weight && f.style === r.style);
        if (row && (row.status === 'failed' || row.status === 'mismatch')) editor.reportFontLoad(row);
        if (r.ok && r.family === def && r.weight === 400 && r.style === 'normal' && editor.fontState.status === 'loading') {
          editor.fontState.status = 'ready';
          editor.fontState.message = jobs.length > 1 ? '其余字体仍在加载…' : '';
        }
        editor.renderVersion.value++;
        return r;
      });
    };
    const isRegular = (j: (typeof jobs)[number]) =>
      j.font.family === def && j.face.weight === 400 && (j.face.style ?? 'normal') === 'normal';
    const first = jobs.find(isRegular);
    const rest = first ? jobs.filter((j) => j !== first) : jobs;
    const run = (list: typeof jobs) => Promise.all(list.map((j) => apply(j.font, j.face)));
    const results: FontLoadResult[] = [];
    if (!first || rest.length === 0) {
      results.push(...(await run(jobs)));
    } else {
      let restTask: Promise<FontLoadResult[]> | undefined;
      const startRest = () => {
        if (restTask || !current()) return;
        restTask = run(rest);
      };
      const timer = setTimeout(startRest, editor.fontRegularHeadStartMs);
      try {
        results.push(await apply(first.font, first.face));
      } finally {
        clearTimeout(timer);
      }
      if (!current()) return;
      startRest();
      if (restTask) results.push(...(await restTask));
    }
    if (!current()) return;
    const failed = results.filter((r) => !r.ok);
    const mismatch = results.filter((r) => r.sha256Mismatch);
    if (editor.fonts.isEmpty()) {
      editor.fontState.status = 'error';
      editor.fontState.message = '字体全部加载失败，文字无法渲染';
    } else {
      editor.fontState.status = 'ready';
      editor.fontState.message = failed.length ? `${failed.length} 个字体文件加载失败` : mismatch.length ? '字体指纹与清单不一致，排版可能与打印端不同' : '';
    }
    editor.renderVersion.value++;
  } catch (e) {
    if (!current()) return;
    editor.fonts.replaceWith(new FontRegistry());
    editor.fontState.status = 'error';
    editor.fontState.message = e instanceof Error ? e.message : String(e);
    editor.events.emit('error', { message: editor.fontState.message, error: e });
  }
}

/** Replace the registered fonts (host `setFonts`), e.g. after the host added a font to its manifest. */
export function setEditorFonts(editor: Editor, fonts: NonNullable<DesignerOptions['fonts']>): Promise<void> {
  editor.fontGeneration++;
  (editor.options as DesignerOptions).fonts = { ...editor.options.fonts, manifest: undefined, manifestUrl: undefined, ...fonts };
  editor.fontFaces.value = [];
  editor.resetFontReports();
  editor.renderVersion.value++;
  return loadEditorFonts(editor);
}

/** Page mask → canvas: ink black, cover-only white, rest transparent. */
export function maskToCanvas(m: PageMask): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, m.w);
  c.height = Math.max(1, m.h);
  if (!m.w || !m.h) return c;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(m.w, m.h);
  const px = new Uint32Array(img.data.buffer);
  const cover = m.cover ?? m.ink;
  const BLACK = 0xff000000;
  const WHITE = 0xffffffff;
  for (let i = 0; i < m.w * m.h; i++) if (cover[i]) px[i] = m.ink[i] ? BLACK : WHITE;
  ctx.putImageData(img, 0, 0);
  return c;
}

/** 1-bit page bitmap (1 = black) → canvas. */
export function bitmapToCanvas(bitmap: Uint8Array, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const px = new Uint32Array(img.data.buffer);
  for (let i = 0; i < w * h; i++) px[i] = bitmap[i] ? 0xff000000 : 0xffffffff;
  ctx.putImageData(img, 0, 0);
  return c;
}

export function canvasToPng(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 编码失败'))), 'image/png'));
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function readFileText(file: File): Promise<string> {
  return file.text();
}

export function readFileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    input.onchange = () => {
      resolve(input.files?.[0] ?? null);
      input.remove();
    };
    input.oncancel = () => {
      resolve(null);
      input.remove();
    };
    document.body.appendChild(input);
    input.click();
  });
}

export function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80) || 'label';
}
