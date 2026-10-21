import { renderLabel, type Issue, type LabelElement, type LabelTemplate, type VariableField } from '@labelkit/core';
import { bitmapToCanvas, canvasToPng } from './editor/browser';
import type { Editor } from './editor/editor';
import { mountDesigner, type Mounted } from './mount';
import type { DesignerEventName, DesignerEvents, DesignerMode, DesignerOptions } from './types';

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
    this.editor.editElements([id], (el) => Object.assign(el, structuredClone(patch)), { label: '修改元素' });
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
    const out = await renderLabel(ed.template.value, data === undefined ? ed.testData.value : data, { fonts: ed.fonts, images: ed.images, now: ed.now() });
    if (opts.format === 'bitmap') return out.pages.map((p) => ({ width: out.widthDots, height: out.heightDots, dpi: out.dpi, data: p.bitmap }));
    return Promise.all(out.pages.map((p) => canvasToPng(bitmapToCanvas(p.bitmap, out.widthDots, out.heightDots))));
  }

  exportTemplate(): string {
    const t = this.editor.exportTemplate();
    this.editor.events.emit('export', { kind: 'template', template: t });
    return JSON.stringify(t, null, 2);
  }

  exportTestBundle(): Blob {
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

  /** Wait until fonts have loaded (or failed). */
  async whenFontsReady(): Promise<void> {
    const ed = this.editor;
    while (ed.fontState.status === 'loading' || ed.fontState.status === 'idle') await new Promise((r) => setTimeout(r, 50));
  }

  on<K extends DesignerEventName>(name: K, fn: (payload: DesignerEvents[K]) => unknown): () => void {
    return this.editor.events.on(name, fn as never);
  }

  off<K extends DesignerEventName>(name?: K, fn?: (payload: DesignerEvents[K]) => unknown) {
    this.editor.events.off(name, fn as never);
  }

  destroy() {
    this.editor.events.off();
    this.mounted.unmount();
    if (this.ownsHost) this.host.remove();
  }
}
