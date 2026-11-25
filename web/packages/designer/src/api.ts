import { renderLabel, type Issue, type LabelElement, type LabelTemplate, type VariableField } from '@labelkit/core';
import { bitmapToCanvas, canvasToPng, setEditorFonts } from './editor/browser';
import type { Editor, FontFaceState, FontProblem } from './editor/editor';
import { mountDesigner, type Mounted } from './mount';
import type { DesignerEventName, DesignerEvents, DesignerMode, DesignerOptions, TemplateLibraryOptions } from './types';

export interface RenderLocalOptions {
  /** `png` → Blob per label; `bitmap` → 1-bit arrays (1 = black). */
  format?: 'png' | 'bitmap';
}

export interface RenderedBitmap {
  width: number;
  height: number;
  dpi: number;
  data: Uint8Array;
}

/** Framework-agnostic instance API (requirements 3.11.3). */
export class LabelDesigner {
  private mounted: Mounted;
  private host: HTMLElement;
  private ownsHost: boolean;

  private constructor(container: HTMLElement, options: DesignerOptions, shadow: boolean) {
    // Shadow roots cannot be attached to every element, so mount into a child host.
    this.ownsHost = shadow;
    this.host = shadow ? document.createElement('div') : container;
    if (shadow) {
      this.host.style.cssText = 'width:100%;height:100%;display:block';
      container.appendChild(this.host);
    }
    this.mounted = mountDesigner(this.host, options, { shadow });
  }

  static create(container: HTMLElement | string, options: DesignerOptions & { shadow?: boolean } = {}): LabelDesigner {
    const el = typeof container === 'string' ? document.querySelector<HTMLElement>(container) : container;
    if (!el) throw new Error(`LabelDesigner.create: container not found: ${String(container)}`);
    return new LabelDesigner(el, options, options.shadow !== false);
  }

  /** @internal */
  static fromMounted(m: Mounted, host: HTMLElement): LabelDesigner {
    const d = Object.create(LabelDesigner.prototype) as LabelDesigner;
    d.mounted = m;
    d.host = host;
    d.ownsHost = false;
    return d;
  }

  get editor(): Editor {
    return this.mounted.editor;
  }

  getTemplate(): LabelTemplate {
    return this.editor.exportTemplate();
  }

  setTemplate(t: LabelTemplate) {
    this.editor.setTemplate(t);
  }

  setVariables(groups: VariableField[]) {
    this.editor.setVariables(groups);
  }

  setSampleData(data: unknown) {
    this.editor.setHostData(data);
  }

  /** Replace the template library (catalogs, loaders, user template store, permissions). */
  setTemplateLibrary(lib: TemplateLibraryOptions) {
    (this.editor.options as DesignerOptions).templateLibrary = lib;
    this.editor.library.setOptions(lib);
  }

  /** Open the template library dialog (`mine` = "我的模板"). */
  openLibrary(tab: 'library' | 'mine' = 'library') {
    this.editor.ui.libraryTab = tab;
    this.editor.ui.libraryOpen = true;
  }

  closeLibrary() {
    this.editor.ui.libraryOpen = false;
  }

  /** Register fonts (same manifest as the Go side). Resolves when the faces have loaded or failed. */
  setFonts(fonts: NonNullable<DesignerOptions['fonts']>): Promise<void> {
    return setEditorFonts(this.editor, fonts);
  }

  openFontManager() {
    this.editor.ui.fontsOpen = true;
  }

  /** Per-face load and fingerprint status, plus missing/mismatched fonts of the current template. */
  getFontStatus(): { faces: FontFaceState[]; problems: FontProblem[]; defaultFamily: string } {
    return { faces: structuredClone(this.editor.fontFaces.value), problems: structuredClone(this.editor.fontReport.value.problems), defaultFamily: this.editor.fonts.defaultFamily };
  }

  validate(): Issue[] {
    return this.editor.validate();
  }

  undo() {
    this.editor.undo();
  }

  redo() {
    this.editor.redo();
  }

  canUndo(): boolean {
    return this.editor.canUndo.value;
  }

  canRedo(): boolean {
    return this.editor.canRedo.value;
  }

  isDirty(): boolean {
    return this.editor.dirty.value;
  }

  /** Mark the current state as saved (call after the host persisted the template). */
  markSaved() {
    this.editor.markSaved();
  }

  addElement(el: LabelElement): LabelElement | null {
    return this.editor.insertElements([el])[0] ?? null;
  }

  updateElement(id: string, patch: Partial<LabelElement>) {
    this.editor.updateElement(id, patch);
  }

  removeElement(id: string) {
    this.editor.removeElements([id]);
  }

  select(ids: string[]) {
    this.editor.setSelection(ids);
  }

  getSelection(): string[] {
    return [...this.editor.selection.value];
  }

  async renderLocal(data?: unknown, opts: RenderLocalOptions = {}): Promise<Blob[] | RenderedBitmap[]> {
    const ed = this.editor;
    if (data !== undefined) await ed.whenOutputFonts(undefined, data);
    else await ed.whenOutputFonts();
    const out = await renderLabel(ed.template.value, data === undefined ? ed.testData.value : data, { fonts: ed.fonts, images: ed.images, now: ed.now() });
    if (opts.format === 'bitmap') return out.pages.map((p) => ({ width: out.widthDots, height: out.heightDots, dpi: out.dpi, data: p.bitmap }));
    return Promise.all(out.pages.map((p) => canvasToPng(bitmapToCanvas(p.bitmap, out.widthDots, out.heightDots))));
  }

  async exportTemplate(): Promise<string> {
    await this.editor.whenOutputFonts();
    const t = this.editor.exportTemplate();
    this.editor.events.emit('export', { kind: 'template', template: t });
    return JSON.stringify(t, null, 2);
  }

  async exportTestBundle(): Promise<Blob> {
    await this.editor.whenOutputFonts();
    return new Blob([this.editor.exportTestBundle() as BlobPart], { type: 'application/zip' });
  }

  async importTemplate(input: File | Blob | string | LabelTemplate): Promise<boolean> {
    const text = typeof input === 'string' ? input : input instanceof Blob ? await input.text() : JSON.stringify(input);
    return this.editor.importJson(text);
  }

  setMode(mode: DesignerMode) {
    this.editor.setMode(mode);
  }

  getMode(): DesignerMode {
    return this.editor.mode.value;
  }

  /**
   * Wait until every manifest face has settled (loaded, mismatched, or failed).
   * The editor becomes usable earlier, when the default regular face is ready;
   * `fontState.status === 'ready'` is that moment. Output methods wait only for
   * the faces the current template needs (`whenOutputFonts`).
   */
  async whenFontsReady(): Promise<void> {
    await this.editor.whenFontsSettled();
  }

  /** Wait until the current template's faces have settled. */
  whenOutputFonts(): Promise<void> {
    return this.editor.whenOutputFonts();
  }

  on<K extends DesignerEventName>(name: K, fn: (payload: DesignerEvents[K]) => unknown): () => void {
    return this.editor.events.on(name, fn as never);
  }

  off<K extends DesignerEventName>(name?: K, fn?: (payload: DesignerEvents[K]) => unknown) {
    this.editor.events.off(name, fn as never);
  }

  destroy() {
    this.editor.discardDialogQueue();
    this.editor.events.off();
    this.mounted.unmount();
    if (this.ownsHost) this.host.remove();
  }
}
