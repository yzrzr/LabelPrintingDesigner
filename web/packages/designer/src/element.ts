import type { LabelTemplate, VariableField } from '@labelkit/core';
import { LabelDesigner } from './api';
import { DESIGNER_DOM_EVENTS } from './events';
import { mountDesigner, type Mounted } from './mount';
import type { DesignerMode, DesignerOptions } from './types';

const UPGRADED = ['options', 'template', 'variables', 'sampleData'] as const;

function upgradeProperty(el: LabelDesignerElement, key: (typeof UPGRADED)[number]) {
  if (!Object.prototype.hasOwnProperty.call(el, key)) return;
  const value = (el as unknown as Record<string, unknown>)[key];
  delete (el as unknown as Record<string, unknown>)[key];
  (el as unknown as Record<string, unknown>)[key] = value;
}

/**
 * `<label-designer>`: Shadow DOM isolated designer usable from any framework.
 *
 * Attributes: `mode`, `unit`, `layout`, `fonts-manifest`, `fonts-base`.
 * Properties (set before or after connecting): `options`, `template`, `variables`, `sampleData`.
 * Methods are on `.designer` (LabelDesigner), e.g. `setTemplateLibrary()`, `openLibrary()`, `setFonts()`.
 * Events: the designer events as CustomEvents (`detail` = payload). `save` detail has
 * `waitUntil(promise)`; the designer marks itself saved when the promises resolve.
 */
export class LabelDesignerElement extends HTMLElement {
  static observedAttributes = ['mode', 'unit', 'layout', 'fonts-manifest', 'fonts-base'];

  constructor() {
    super();
    for (const key of UPGRADED) upgradeProperty(this, key);
  }

  private mounted: Mounted | null = null;
  private api: LabelDesigner | null = null;
  private pending: DesignerOptions = {};
  private mountQueued = false;

  get options(): DesignerOptions {
    return this.pending;
  }

  set options(o: DesignerOptions) {
    this.pending = { ...this.pending, ...o };
    if (this.mounted) {
      if (o.template) this.api!.setTemplate(o.template);
      if (o.variables) this.api!.setVariables(o.variables);
      if (o.sampleData !== undefined) this.api!.setSampleData(o.sampleData);
      if (o.mode) this.api!.setMode(o.mode);
      if (o.templateLibrary) this.api!.setTemplateLibrary(o.templateLibrary);
      if (o.fonts) void this.api!.setFonts(o.fonts);
    }
  }

  get designer(): LabelDesigner | null {
    return this.api;
  }

  get template(): LabelTemplate | undefined {
    return this.api ? this.api.getTemplate() : this.pending.template;
  }

  set template(t: LabelTemplate | undefined) {
    if (!t) return;
    if (this.api) this.api.setTemplate(t);
    else this.pending.template = t;
  }

  set variables(v: VariableField[]) {
    if (this.api) this.api.setVariables(v);
    else this.pending.variables = v;
  }

  set sampleData(d: unknown) {
    if (this.api) this.api.setSampleData(d);
    else this.pending.sampleData = d;
  }

  get variables(): VariableField[] | undefined {
    return this.api ? this.api.editor.variables.value : this.pending.variables;
  }

  get sampleData(): unknown {
    return this.api ? this.api.editor.hostData.value : this.pending.sampleData;
  }

  connectedCallback() {
    if (this.mounted || this.mountQueued) return;
    if (!this.style.display) this.style.display = 'block';
    // Upgrade happens inside customElements.define(); let the host's script finish setting properties first.
    this.mountQueued = true;
    queueMicrotask(() => {
      this.mountQueued = false;
      if (this.isConnected && !this.mounted) this.mount();
    });
  }

  private mount() {
    const o: DesignerOptions = { ...this.pending };
    const mode = this.getAttribute('mode');
    if (mode) o.mode = mode as DesignerMode;
    const unit = this.getAttribute('unit');
    if (unit) o.unit = unit as DesignerOptions['unit'];
    const layout = this.getAttribute('layout');
    if (layout) o.layout = layout as DesignerOptions['layout'];
    const manifest = this.getAttribute('fonts-manifest');
    const base = this.getAttribute('fonts-base');
    if (manifest || base) o.fonts = { ...o.fonts, ...(manifest ? { manifestUrl: manifest } : {}), ...(base ? { baseUrl: base } : {}) };
    this.mounted = mountDesigner(this, o, { shadow: true });
    this.api = LabelDesigner.fromMounted(this.mounted, this);
    for (const name of DESIGNER_DOM_EVENTS) {
      this.mounted.editor.events.on(name, (payload) => {
        if (name === 'save') {
          const waits: Promise<unknown>[] = [];
          const detail = { ...(payload as object), waitUntil: (p: Promise<unknown>) => waits.push(p) };
          this.dispatchEvent(new CustomEvent(name, { detail }));
          return Promise.all(waits).then((r) => !r.includes(false));
        }
        this.dispatchEvent(new CustomEvent(name, { detail: payload }));
        return undefined;
      });
    }
  }

  disconnectedCallback() {
    // Moving the element within the DOM fires disconnect+connect; defer teardown.
    queueMicrotask(() => {
      if (this.isConnected || !this.mounted) return;
      if (this.api) {
        this.pending = {
          ...this.pending,
          template: this.api.getTemplate(),
          variables: this.mounted.editor.variables.value,
          sampleData: this.mounted.editor.hostData.value,
        };
      }
      this.mounted.editor.discardDialogQueue();
      this.mounted.editor.events.off();
      this.mounted.unmount();
      this.mounted = null;
      this.api = null;
    });
  }

  attributeChangedCallback(name: string, _old: string | null, value: string | null) {
    if (!this.api || value === null) return;
    if (name === 'mode') this.api.setMode(value as DesignerMode);
    else if (name === 'unit') this.api.editor.ui.unit = value as DesignerOptions['unit'] & string;
  }
}

export function defineLabelDesignerElement(tag = 'label-designer') {
  if (!customElements.get(tag)) customElements.define(tag, class extends LabelDesignerElement {});
}

declare global {
  interface HTMLElementTagNameMap {
    'label-designer': LabelDesignerElement;
  }
}
