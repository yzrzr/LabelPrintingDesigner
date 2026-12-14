import {
  assertImagePayload,
  assignUniqueIds,
  buildTestBundle,
  createElement,
  createTemplate,
  childElementLists,
  collectIds,
  ensureSchemaVersion,
  CachedImageProvider,
  DEFAULT_PRINTERS,
  DEFAULT_SIZE_PRESETS,
  deepClone,
  filterPresets,
  FontRegistry,
  GENERATOR,
  pickWeight,
  History,
  embeddedImageIsJpeg,
  importTemplate,
  newId,
  JPEG_PREVIEW_NOTE,
  mmToDots,
  parsePathString,
  recordEvalScopes,
  referencedVariables,
  resolvePath,
  renderTemplate,
  sampleDataFromVariables,
  stackChildExtent,
  templateDpi,
  toRfc3339,
  uniqueId,
  validateSchema,
  validateTemplate,
  type ChangeEvent,
  type DisplayUnit,
  type ElementType,
  type EvalScope,
  type Asset,
  type FontRef,
  type GrayImage,
  type Issue,
  type LabelElement,
  type LabelTemplate,
  type ListElement,
  type PrinterPreset,
  type StackElement,
  type SizePreset,
  type TextElement,
  type VariableField,
  type Warning,
} from '@labelkit/core';
import { computed, markRaw, reactive, ref, shallowRef, type ComputedRef } from 'vue';
import type { DesignerEvents, DesignerMode, DesignerOptions } from '../types';
import { alignItems, distributeItems, type AlignKind } from './align';
import { Emitter } from './emitter';
import { boundsOf, MIN_SIZE, r2, unionRects, type Point, type Rect } from './geometry';
import {
  allowsImageUrl,
  allowsImageVariable,
  imageSourceBlockedMessage,
  introducedImageSourceBlocks,
  rejectDroppedImageLink,
  withoutDisallowedImageSources,
} from './image-source';
import { containerInfo, draftElements, findList, findStack, isStackScope, sectionGeometry, type ContainerInfo, type EditScope, type SectionName } from './scope';
import { TemplateLibrary } from '../library/library';

export const EXT_KEY = 'labelkit.designer';
export const PX_PER_MM = 96 / 25.4;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
export const CLIPBOARD_KIND = 'labelkit/elements';

export interface Guides {
  x: number[];
  y: number[];
}

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  run?: () => void;
}

export interface UiState {
  unit: DisplayUnit;
  showGrid: boolean;
  gridSize: number;
  snap: boolean;
  snapToGrid: boolean;
  /** Arrow keys move by one printer dot instead of 0.1 mm (ED-08). */
  nudgeByDot: boolean;
  /** Last interaction was touch or pen (TC-07). Stays false while the session switch is off. */
  touch: boolean;
  /** Touch-sized controls everywhere (TC-21/TC-24). */
  coarse: boolean;
  /**
   * Session touch-layout switch. `null` follows `(any-pointer: coarse)` until the user toggles.
   * Not persisted. Ignored when `options.layout` is `'touch'` or `'desktop'`.
   */
  touchOverride: boolean | null;
  /** Tap toggles selection membership (TC-09). */
  multiSelect: boolean;
  leftTab: 'insert' | 'layers' | 'variables' | 'data';
  rightTab: 'props' | 'page';
  previewOpen: boolean;
  /**
   * Always `'smooth'`. The dots canvas display was removed.
   * `setRenderMode` still accepts `'dots'` and ignores it.
   */
  renderMode: RenderMode;
  libraryOpen: boolean;
  libraryTab: 'library' | 'mine';
  fontsOpen: boolean;
  alignTo: 'auto' | 'page' | 'selection';
  printerId: string;
  menu: { x: number; y: number; items: ContextMenuItem[] } | null;
  toast: { message: string; kind: 'info' | 'error'; at: number } | null;
  /** Non-modal notice. Rendered in the overlay stack; must not take focus. */
  notice: { message: string } | null;
  dialog: { title: string; message: string; details?: string[]; actions?: DialogAction[] } | null;
}

export interface DialogAction {
  id: string;
  label: string;
  primary?: boolean;
}

export type DataSource = 'sample' | 'host' | 'manual';

/**
 * `'dots'` remains in the union so existing callers type-check.
 * The editing canvas no longer reads it.
 */
export type RenderMode = 'smooth' | 'dots';

/**
 * Effective control density.
 * Host `layout: 'touch' | 'desktop'` wins. Otherwise the session switch, else the device.
 */
export function resolveCoarseLayout(layout: DesignerOptions['layout'], deviceCoarse: boolean, override: boolean | null): boolean {
  if (layout === 'touch') return true;
  if (layout === 'desktop') return false;
  return override ?? deviceCoarse;
}

export interface FontState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  message: string;
}

/** One manifest face as loaded by the designer (font management panel). */
export interface FontFaceState {
  family: string;
  weight: number;
  style: string;
  url?: string;
  status: 'loading' | 'ok' | 'mismatch' | 'failed';
  expectedSha256?: string;
  actualSha256?: string;
  bytes?: number;
  error?: string;
}

export interface FontProblem {
  kind: 'missing' | 'fingerprint' | 'failed';
  family: string;
  weight?: number;
  /** Family actually used instead. */
  usedFamily?: string;
  templateSha256?: string;
  localSha256?: string;
  elementIds: string[];
  message: string;
}

export interface FontReport {
  /** Family → ids of elements using it (list children included). */
  usage: Map<string, string[]>;
  problems: FontProblem[];
}

interface ClipboardPayload {
  kind: typeof CLIPBOARD_KIND;
  version: '1.0';
  elements: LabelElement[];
  assets?: LabelTemplate['assets'];
}

export interface EditorEnv {
  /** Decode an image URL into gray pixels (pure JS, not canvas). */
  loadImage?: (src: string) => Promise<GrayImage>;
  now?: () => Date;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

const STACK_NEST_MSG = '纵向排列内不能放列表或纵向排列';
const LIST_NEST_MSG = '列表内不能放列表或纵向排列';

/**
 * Ungroup: carry the stack's hidden / printable / visibleIf / showOn onto a child (in place). Conditions are
 * joined with && (the stack's first); a child page setting other than 'all' that differs from the stack's is
 * kept, and false is returned for it.
 */
function inheritStackSettings(stack: StackElement, child: LabelElement): boolean {
  if (stack.hidden) child.hidden = true;
  if (stack.printable === false) child.printable = false;
  const a = stack.visibleIf?.trim() ? stack.visibleIf : undefined;
  const b = child.visibleIf?.trim() ? child.visibleIf : undefined;
  if (a) child.visibleIf = b ? `(${a}) && (${b})` : a;
  const on = stack.showOn && stack.showOn !== 'all' ? stack.showOn : undefined;
  if (!on) return true;
  if (!child.showOn || child.showOn === 'all') child.showOn = on;
  return child.showOn === on;
}

function walkElements(els: LabelElement[], fn: (el: LabelElement) => void) {
  for (const el of els) {
    fn(el);
    for (const list of childElementLists(el)) walkElements(list, fn);
  }
}

/**
 * Keep only assets an image `src` can reach. `asset:<id>` keeps that id. A source with
 * `{{…}}` whose literal part starts with `asset:` (`asset:tag_{{kind}}`) keeps every id with
 * that prefix. A pure variable (`{{sku.image}}`) is not treated as an asset reference.
 */
function referencedAssets(t: LabelTemplate): NonNullable<LabelTemplate['assets']> | undefined {
  if (!t.assets) return t.assets;
  const exact = new Set<string>();
  const prefixes: string[] = [];
  walkElements(t.elements, (el) => {
    if (el.type !== 'image') return;
    const src = el.props.src.trim();
    if (!src.startsWith('asset:')) return;
    const at = src.indexOf('{{');
    if (at < 0) exact.add(src.slice(6));
    else prefixes.push(src.slice(6, at));
  });
  const out: NonNullable<LabelTemplate['assets']> = {};
  for (const [k, v] of Object.entries(t.assets)) if (exact.has(k) || prefixes.some((p) => k.startsWith(p))) out[k] = v;
  return out;
}

/** Set a nested field. `path` is relative to the element. Missing objects along the path are created. */
function applyProp(el: LabelElement, path: (string | number)[], value: unknown) {
  if (!path.length) return;
  let o = el as unknown as Record<string | number, unknown>;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i]!;
    if (o[k] === undefined || o[k] === null || typeof o[k] !== 'object') o[k] = {};
    o = o[k] as Record<string | number, unknown>;
  }
  const last = path[path.length - 1]!;
  if (value === undefined) delete o[last];
  else o[last] = value;
}

export class Editor {
  readonly options: DesignerOptions;
  readonly events = new Emitter<DesignerEvents & Record<string, unknown>>();
  readonly history: History<LabelTemplate>;
  readonly fonts: FontRegistry;
  readonly images: CachedImageProvider;
  readonly env: EditorEnv;

  readonly template = shallowRef<LabelTemplate>(null as unknown as LabelTemplate);
  readonly selection = shallowRef<string[]>([]);
  readonly scope = shallowRef<EditScope | null>(null);
  readonly mode = ref<DesignerMode>('design');
  readonly editingId = ref<string | null>(null);
  readonly canUndo = ref(false);
  readonly canRedo = ref(false);
  readonly dirty = ref(false);
  /** Bumped when fonts, images or test data change: invalidates render caches. */
  readonly renderVersion = ref(0);
  readonly fontState = reactive<FontState>({ status: 'idle', message: '' });
  readonly fontFaces = ref<FontFaceState[]>([]);
  readonly fontReport: ComputedRef<FontReport>;
  readonly library: TemplateLibrary;
  readonly view = reactive({ zoom: 1, panX: 0, panY: 0, width: 0, height: 0 });
  readonly ui: UiState;
  readonly variables = shallowRef<VariableField[]>([]);
  readonly hostData = shallowRef<unknown>(undefined);
  readonly manualData = ref('');
  readonly dataSource = ref<DataSource>('sample');
  readonly renderWarnings = shallowRef<Warning[]>([]);
  readonly sizePresets = shallowRef<SizePreset[]>(DEFAULT_SIZE_PRESETS);
  readonly printers = shallowRef<PrinterPreset[]>(DEFAULT_PRINTERS);

  readonly container: ComputedRef<ContainerInfo>;
  readonly selectedElements: ComputedRef<LabelElement[]>;
  readonly effectiveVariables: ComputedRef<VariableField[]>;
  readonly testData: ComputedRef<unknown>;
  readonly manualDataError = ref('');
  readonly guides: ComputedRef<Guides>;
  readonly printer: ComputedRef<PrinterPreset | undefined>;
  readonly filteredPresets: ComputedRef<SizePreset[]>;

  private clipboard: ClipboardPayload | null = null;
  private pasteCount = 0;
  /** Image elements omitted by insertElements because their source is turned off. */
  private imageSourcesDropped = 0;
  private reportedFonts = new Set<string>();
  /** Bumped by setFonts() so a superseded manifest load does not overwrite state. */
  fontGeneration = 0;
  /** How long render/export/print wait for a face that is still loading. */
  fontWaitMs = 120_000;
  /**
   * The default family's regular face keeps the network to itself for this long.
   * Other weights start after it succeeds or fails, or when this wait elapses
   * with the request still outstanding. 10s covers the 1.6MB regular file down
   * to about 1.5 Mbps, so a slow download is not shared with bold. A request
   * that has not returned by then is treated as stuck. `fontWaitMs` still marks
   * faces that never settle as failed.
   */
  fontRegularHeadStartMs = 10_000;

  constructor(options: DesignerOptions = {}, env: EditorEnv = {}) {
    this.options = options;
    this.env = env;
    this.fonts = markRaw(new FontRegistry(options.fonts?.defaultFamily));
    this.images = markRaw(
      new CachedImageProvider(
        (src) => (env.loadImage ? env.loadImage(this.resolveUrl(src)) : Promise.reject(new Error('no image loader'))),
        () => this.renderVersion.value++,
      ),
    );
    this.mode.value = options.mode ?? 'design';
    if (options.presets?.sizes) this.sizePresets.value = options.presets.sizes;
    if (options.presets?.printers) this.printers.value = options.presets.printers;
    this.ui = reactive<UiState>({
      unit: options.unit ?? 'mm',
      showGrid: true,
      gridSize: 1,
      snap: true,
      snapToGrid: false,
      nudgeByDot: false,
      touch: false,
      coarse: options.layout === 'touch',
      touchOverride: null,
      multiSelect: false,
      leftTab: 'insert',
      rightTab: 'props',
      previewOpen: false,
      renderMode: 'smooth',
      libraryOpen: false,
      libraryTab: 'library',
      fontsOpen: false,
      alignTo: 'auto',
      printerId: options.presets?.printerId ?? (options.presets?.printers ?? DEFAULT_PRINTERS)[0]?.id ?? '',
      menu: null,
      toast: null,
      notice: null,
      dialog: null,
    });
    this.variables.value = options.variables ?? [];
    this.hostData.value = options.sampleData;
    this.dataSource.value = options.sampleData !== undefined ? 'host' : 'sample';

    const initial = options.template ? this.prepareIncoming(options.template) : this.blankTemplate();
    this.history = new History<LabelTemplate>(initial, { limit: 200 });
    this.template.value = initial;
    this.history.onChange((e) => this.onHistoryChange(e));
    this.noteJpegPreview(initial);

    this.container = computed(() => containerInfo(this.template.value, this.scope.value));
    this.selectedElements = computed(() => {
      const ids = new Set(this.selection.value);
      return this.container.value.elements.filter((e) => ids.has(e.id));
    });
    this.effectiveVariables = computed(() => (this.variables.value.length ? this.variables.value : this.template.value.variableSchema ?? []));
    this.testData = computed(() => {
      switch (this.dataSource.value) {
        case 'host':
          return this.hostData.value ?? sampleDataFromVariables(this.effectiveVariables.value);
        case 'manual':
          try {
            return this.manualData.value.trim() ? JSON.parse(this.manualData.value) : {};
          } catch {
            return sampleDataFromVariables(this.effectiveVariables.value);
          }
        default:
          return sampleDataFromVariables(this.effectiveVariables.value);
      }
    });
    this.guides = computed(() => {
      const ext = this.template.value.extensions?.[EXT_KEY] as { guides?: Partial<Guides> } | undefined;
      return { x: ext?.guides?.x ?? [], y: ext?.guides?.y ?? [] };
    });
    this.printer = computed(() => this.printers.value.find((p) => p.id === this.ui.printerId));
    this.filteredPresets = computed(() => filterPresets(this.sizePresets.value, this.printer.value));
    this.fontReport = computed(() => this.computeFontReport());
    this.library = new TemplateLibrary(this);
  }

  // ---------------------------------------------------------------------------
  // Template lifecycle

  get readonly(): boolean {
    return this.mode.value !== 'design';
  }

  blankTemplate(size?: { width: number; height: number }): LabelTemplate {
    const s = size ?? this.options.presets?.defaultSize ?? { width: 60, height: 40 };
    const t = createTemplate({ width: s.width, height: s.height, family: this.fonts.defaultFamily });
    const p = this.printer?.value ?? DEFAULT_PRINTERS[0];
    if (p && t.printProfile && (p.dpi === 203 || p.dpi === 300 || p.dpi === 600)) t.printProfile.dpi = p.dpi;
    return t;
  }

  private prepareIncoming(t: LabelTemplate): LabelTemplate {
    return deepClone(t);
  }

  setTemplate(t: LabelTemplate, opts: { markSaved?: boolean; jpegNotice?: boolean } = {}) {
    this.exitTextEdit();
    this.scope.value = null;
    this.selection.value = [];
    this.history.reset(this.prepareIncoming(t));
    if (opts.markSaved === false) this.history.markUnsaved();
    this.syncFlags();
    this.fitSoon();
    if (opts.jpegNotice !== false) this.noteJpegPreview(t);
  }

  /**
   * One notice when a loaded template still embeds a JPEG. Uploaded JPEGs are stored as PNG.
   * The event is deferred to a microtask so a host can subscribe in the same synchronous turn
   * as `create()` / `setTemplate()` (the same window as `ready`).
   */
  private noteJpegPreview(t: LabelTemplate): string | null {
    if (this.jpegPreviewNoted) return null;
    const jpeg = Object.values(t.assets ?? {}).some((a) => embeddedImageIsJpeg(a));
    if (!jpeg) return null;
    this.jpegPreviewNoted = true;
    if (this.options.features?.jpegPreviewNotice !== false) this.ui.notice = { message: JPEG_PREVIEW_NOTE };
    const message = JPEG_PREVIEW_NOTE;
    queueMicrotask(() => this.events.emit('jpegPreviewNotice', { message }));
    return message;
  }

  newTemplate(preset: SizePreset | { width: number; height: number } | null) {
    const t = this.blankTemplate(preset ?? undefined);
    if (preset && 'name' in preset) t.meta!.name = `新建标签 ${preset.name}`;
    this.setTemplate(t);
    this.events.emit('templateCreateFromPreset', { template: t, preset: preset && 'id' in preset ? preset : null });
  }

  private fitPending = false;
  /** Imported JPEG preview is approximate; say so once per designer. */
  private jpegPreviewNoted = false;
  private dialogWait: ((id: string) => void) | null = null;
  /** Ordinary dialogs requested while a choice dialog is open. */
  private dialogQueue: { title: string; message: string; details?: string[] }[] = [];
  /** The dialog on screen was shifted off `dialogQueue` and must be put back if a later showDialog covers it. */
  private dialogFromQueue = false;
  private dialogFlushQueued = false;
  fitSoon() {
    if (this.fitPending) return;
    this.fitPending = true;
    const run = () => {
      this.fitPending = false;
      this.fit();
    };
    if (typeof requestAnimationFrame !== 'undefined') requestAnimationFrame(run);
    else run();
  }

  private onHistoryChange(e: ChangeEvent<LabelTemplate>) {
    const prev = this.template.value;
    this.template.value = e.state;
    if (prev && prev !== e.state && (prev.printProfile !== e.state.printProfile || prev.assets !== e.state.assets || prev.dataBinding !== e.state.dataBinding)) {
      this.renderVersion.value++;
    }
    if (e.source !== 'edit') this.reconcileSelection();
    this.syncFlags();
    this.events.emit('change', { template: e.state, patches: e.patches, source: e.source });
  }

  private reconcileSelection() {
    const sc = this.scope.value;
    if (isStackScope(sc)) {
      if (!findStack(this.template.value, sc.stackId)) this.scope.value = null;
    } else if (sc) {
      const list = findList(this.template.value, sc.listId);
      if (!list || !list.props[sc.section]) this.scope.value = null;
    }
    const ids = new Set(this.container.value.elements.map((e) => e.id));
    const next = this.selection.value.filter((id) => ids.has(id));
    if (next.length !== this.selection.value.length) this.setSelection(next);
  }

  private syncFlags() {
    this.canUndo.value = this.history.canUndo;
    this.canRedo.value = this.history.canRedo;
    const d = this.history.dirty;
    if (d !== this.dirty.value) {
      this.dirty.value = d;
      this.events.emit('dirtyChange', { dirty: d });
    }
  }

  undo() {
    if (this.readonly) return;
    this.exitTextEdit();
    this.history.undo();
  }

  redo() {
    if (this.readonly) return;
    this.exitTextEdit();
    this.history.redo();
  }

  markSaved() {
    this.history.markSaved();
    this.syncFlags();
  }

  /**
   * Replace fields on one element. `id` and `type` cannot change.
   * The merged element must pass the template schema, otherwise the edit is refused.
   */
  updateElement(id: string, patch: Partial<LabelElement>): boolean {
    if (this.readonly) return false;
    let current: LabelElement | undefined;
    walkElements(this.template.value.elements, (el) => {
      if (el.id === id) current = el;
    });
    if (!current) return false;
    const target = current;
    const src = deepClone(patch) as Partial<LabelElement>;
    delete (src as { id?: unknown }).id;
    delete (src as { type?: unknown }).type;
    const next = deepClone(target);
    Object.assign(next, src);
    next.id = target.id;
    next.type = target.type;
    const blocked = this.imageSourcesRestricted() ? introducedImageSourceBlocks(target, next, this.options.features?.imageSources) : [];
    if (blocked.length) {
      this.toast(imageSourceBlockedMessage(blocked), 'error');
      return false;
    }
    const probe = createTemplate({ width: this.template.value.page.width, height: this.template.value.page.height });
    probe.elements = [next];
    const errors = validateSchema(probe).filter((e) => e.path.startsWith('/elements'));
    if (errors.length) {
      this.toast(`元素未通过校验：${errors[0]!.message}`, 'error');
      return false;
    }
    this.editElements(
      [id],
      (el) => {
        Object.assign(el, src);
        el.id = target.id;
        el.type = target.type;
      },
      { label: '修改元素' },
    );
    return true;
  }

  // ---------------------------------------------------------------------------
  // Mutations

  edit(recipe: (draft: LabelTemplate) => void, opts: { label?: string; key?: string } = {}): boolean {
    if (this.readonly) return false;
    const changed = this.history.update((d) => recipe(d as unknown as LabelTemplate), opts);
    if (changed) this.syncFlags();
    return changed;
  }

  /** Edit elements of the current scope by id. */
  editElements(ids: string[], fn: (el: LabelElement, draft: LabelTemplate) => void, opts: { label?: string; key?: string } = {}): boolean {
    const set = new Set(ids);
    const scope = this.scope.value;
    return this.edit((d) => {
      const els = draftElements(d, scope);
      if (!els) return;
      for (const el of els) if (set.has(el.id)) fn(el, d);
    }, opts);
  }

  /** Set a nested property on several elements (path relative to the element). Coalesces repeated edits. */
  setProp(ids: string[], path: (string | number)[], value: unknown, label = '修改属性', opts?: { imageUpload?: boolean }): boolean {
    if (!opts?.imageUpload && this.imageSrcAssignmentBlocked(ids, path, value)) return false;
    return this.editElements(ids, (el) => applyProp(el, path, value), { label, key: `${ids.join(',')}:${path.join('.')}` });
  }

  /**
   * Set image `props.src`. `upload` is the file button: the string from `assets.uploadImage`
   * or an `asset:` key is stored even when URL or variable sources are turned off.
   */
  setImageSrc(ids: string[], src: string, label = '图片来源', via: 'edit' | 'upload' = 'edit'): boolean {
    return this.setProp(ids, ['props', 'src'], src, label, via === 'upload' ? { imageUpload: true } : undefined);
  }

  allowsImageUrl(): boolean {
    return allowsImageUrl(this.options.features?.imageSources);
  }

  allowsImageVariable(): boolean {
    return allowsImageVariable(this.options.features?.imageSources);
  }

  /**
   * A link dragged onto the canvas. This does not assign the URL (that was never a source).
   * When URL sources are off, the drop is rejected and a toast explains why.
   * Returns true when the drop was rejected.
   */
  dropImageLink(uriList: string, plain = ''): boolean {
    const message = rejectDroppedImageLink(uriList, plain, this.allowsImageUrl());
    if (!message) return false;
    this.toast(message, 'error');
    return true;
  }

  private imageSourcesRestricted(): boolean {
    const sources = this.options.features?.imageSources;
    return sources?.url === false || sources?.variable === false;
  }

  /**
   * Refuse `setProp` when the write would put a turned-off source on an image,
   * including an image nested in a list. Images that already have that src stay.
   * `editor.edit` is not checked: a host recipe can still change the draft.
   */
  private imageSrcAssignmentBlocked(ids: string[], path: (string | number)[], value: unknown): boolean {
    if (!this.imageSourcesRestricted()) return false;
    const set = new Set(ids);
    const blocked = this.container.value.elements.flatMap((el) => {
      if (!set.has(el.id)) return [];
      const next = deepClone(el);
      applyProp(next, path, value);
      return introducedImageSourceBlocks(el, next, this.options.features?.imageSources);
    });
    if (!blocked.length) return false;
    this.toast(imageSourceBlockedMessage(blocked), 'error');
    return true;
  }

  beginTransaction(label: string) {
    if (!this.readonly) this.history.begin(label);
  }

  commitTransaction() {
    this.history.commit();
    this.syncFlags();
  }

  rollbackTransaction() {
    this.history.rollback();
    this.syncFlags();
  }

  addElement(type: ElementType, at?: Point, opts: { select?: boolean } = {}): LabelElement | null {
    if (this.readonly) return null;
    const allowed = this.options.features?.elements;
    if (allowed && !allowed.includes(type)) return null;
    const c = this.container.value;
    if ((c.list || c.stack) && (type === 'list' || type === 'stack')) {
      this.toast(c.stack ? STACK_NEST_MSG : LIST_NEST_MSG, 'error');
      return null;
    }
    const taken = this.takenIds(c);
    const el = createElement(type, { x: 0, y: 0 }, taken, this.fonts.defaultFamily);
    if (c.list) {
      el.height = Math.min(el.height, c.size.h);
      if (el.type === 'text') el.props.font.size = Math.min(el.props.font.size, 8);
    }
    const b = boundsOf(el);
    let x = at ? at.x - c.origin.x - b.w / 2 : (c.size.w - b.w) / 2;
    let y = at ? at.y - c.origin.y - b.h / 2 : (c.size.h - b.h) / 2;
    if (!at) {
      const n = this.pasteCount++ % 5;
      x += n * 2;
      y += n * 2;
    }
    x = clamp(x, 0, Math.max(0, c.size.w - b.w));
    y = clamp(y, 0, Math.max(0, c.size.h - b.h));
    el.x = r2(x);
    el.y = r2(y);
    return this.insertElements([el], opts.select !== false)[0] ?? null;
  }

  /** Insert fully formed elements into the current scope (ids made unique). */
  insertElements(els: LabelElement[], select = true): LabelElement[] {
    if (this.readonly || !els.length) return [];
    const scope = this.scope.value;
    const c = this.container.value;
    const taken = this.takenIds(c);
    const prepared: LabelElement[] = [];
    let refused = false;
    for (const src of els) {
      // Schema: list sections and stacks hold neither lists nor stacks.
      if ((c.list || c.stack) && (src.type === 'list' || src.type === 'stack')) {
        refused = true;
        continue;
      }
      const el = deepClone(src);
      assignUniqueIds(el, taken);
      prepared.push(el);
    }
    if (refused) this.toast(c.stack ? STACK_NEST_MSG : LIST_NEST_MSG, 'error');
    const filtered = withoutDisallowedImageSources(prepared, this.options.features?.imageSources);
    if (filtered.blocked.length) {
      this.imageSourcesDropped += filtered.blocked.length;
      this.toast(imageSourceBlockedMessage(filtered.blocked), 'error');
    }
    const added = filtered.elements;
    if (!added.length) return [];
    this.edit(
      (d) => {
        draftElements(d, scope)?.push(...added);
      },
      { label: '添加元素' },
    );
    if (select) this.setSelection(added.map((e) => e.id));
    this.events.emit('elementAdd', { elements: added });
    return added;
  }

  removeElements(ids: string[]) {
    if (this.readonly || !ids.length || this.options.features?.allowDelete === false) return;
    const set = new Set(ids);
    const scope = this.scope.value;
    const removed = this.container.value.elements.filter((e) => set.has(e.id) && !e.locked).map((e) => e.id);
    if (!removed.length) return;
    const rm = new Set(removed);
    this.edit(
      (d) => {
        const els = draftElements(d, scope);
        if (!els) return;
        for (let i = els.length - 1; i >= 0; i--) if (rm.has(els[i].id)) els.splice(i, 1);
      },
      { label: '删除元素' },
    );
    this.setSelection(this.selection.value.filter((id) => !rm.has(id)));
    this.events.emit('elementRemove', { ids: removed });
  }

  deleteSelection() {
    this.removeElements(this.selection.value);
  }

  moveBy(ids: string[], dx: number, dy: number, label = '移动') {
    this.editElements(
      ids,
      (el) => {
        if (el.locked) return;
        el.x = r2(el.x + dx);
        el.y = r2(el.y + dy);
      },
      { label, key: `nudge:${ids.join(',')}` },
    );
  }

  nudge(dirX: number, dirY: number, big: boolean) {
    const ids = this.selection.value;
    if (!ids.length) return;
    const dpi = this.template.value.printProfile?.dpi ?? 203;
    const step = this.ui.nudgeByDot ? (big ? 10 : 1) * (25.4 / dpi) : big ? 1 : 0.1;
    if (this.ui.nudgeByDot) {
      this.editElements(
        ids,
        (el) => {
          if (el.locked) return;
          el.x = Math.round((el.x + dirX * step) * 10000) / 10000;
          el.y = Math.round((el.y + dirY * step) * 10000) / 10000;
        },
        { label: '微调', key: `nudge:${ids.join(',')}` },
      );
    } else this.moveBy(ids, dirX * step, dirY * step, '微调');
  }

  rotate(ids: string[], delta: 90 | -90) {
    this.editElements(
      ids,
      (el) => {
        if (el.type === 'line' || el.type === 'list' || el.type === 'stack' || el.locked) return;
        const r = (((el.rotation ?? 0) + delta) % 360 + 360) % 360;
        if (r) el.rotation = r as 90 | 180 | 270;
        else delete el.rotation;
      },
      { label: '旋转' },
    );
  }

  reorder(ids: string[], dir: 'front' | 'back' | 'forward' | 'backward') {
    const set = new Set(ids);
    const scope = this.scope.value;
    this.edit(
      (d) => {
        const els = draftElements(d, scope);
        if (!els) return;
        const picked = els.filter((e) => set.has(e.id));
        if (!picked.length) return;
        if (dir === 'front' || dir === 'back') {
          const rest = els.filter((e) => !set.has(e.id));
          const next = dir === 'front' ? [...rest, ...picked] : [...picked, ...rest];
          els.splice(0, els.length, ...next);
        } else if (dir === 'forward') {
          for (let i = els.length - 2; i >= 0; i--)
            if (set.has(els[i].id) && !set.has(els[i + 1].id)) [els[i], els[i + 1]] = [els[i + 1], els[i]];
        } else {
          for (let i = 1; i < els.length; i++) if (set.has(els[i].id) && !set.has(els[i - 1].id)) [els[i], els[i - 1]] = [els[i - 1], els[i]];
        }
      },
      { label: '调整图层' },
    );
  }

  /** Move element `id` to index `to` in the current container (layers panel drag). */
  moveToIndex(id: string, to: number) {
    const scope = this.scope.value;
    this.edit(
      (d) => {
        const els = draftElements(d, scope);
        if (!els) return;
        const from = els.findIndex((e) => e.id === id);
        if (from < 0) return;
        const [el] = els.splice(from, 1);
        els.splice(clamp(to, 0, els.length), 0, el);
      },
      { label: '调整图层' },
    );
  }

  toggleFlag(ids: string[], flag: 'locked' | 'hidden') {
    const els = this.container.value.elements.filter((e) => ids.includes(e.id));
    const on = !els.every((e) => e[flag]);
    this.editElements(
      ids,
      (el) => {
        if (on) el[flag] = true;
        else delete el[flag];
      },
      { label: flag === 'locked' ? (on ? '锁定' : '解锁') : on ? '隐藏' : '显示' },
    );
    if (flag === 'hidden' && on) this.setSelection(this.selection.value.filter((id) => !ids.includes(id)));
  }

  private alignReference(rects: Rect[]): Rect {
    const c = this.container.value;
    const containerRect = { x: c.origin.x, y: c.origin.y, w: c.size.w, h: c.size.h };
    const mode = this.ui.alignTo === 'auto' ? (rects.length > 1 ? 'selection' : 'page') : this.ui.alignTo;
    if (mode === 'selection' && rects.length > 1) return unionRects(rects)!;
    return containerRect;
  }

  align(kind: AlignKind) {
    const c = this.container.value;
    const items = this.selectedElements.value.filter((e) => !e.locked).map((e) => ({ id: e.id, rect: boundsOf(e, c.origin) }));
    if (!items.length) return;
    const moves = alignItems(items, kind, this.alignReference(items.map((i) => i.rect)));
    this.applyMoves(moves, '对齐');
  }

  distribute(axis: 'x' | 'y') {
    const c = this.container.value;
    const items = this.selectedElements.value.filter((e) => !e.locked).map((e) => ({ id: e.id, rect: boundsOf(e, c.origin) }));
    if (items.length < 3) {
      this.toast('等间距分布至少需要选中 3 个元素');
      return;
    }
    this.applyMoves(distributeItems(items, axis), '等间距分布');
  }

  /** Make every selected element as wide/high as the first selected one. */
  sameSize(dim: 'width' | 'height') {
    const sel = this.selectedElements.value.filter((e) => e.type !== 'line');
    if (sel.length < 2) return;
    const first = sel.find((e) => e.id === this.selection.value[0]) ?? sel[0];
    const v = first[dim];
    this.editElements(
      sel.map((e) => e.id),
      (el) => {
        if (!el.locked) el[dim] = v;
      },
      { label: dim === 'width' ? '等宽' : '等高' },
    );
  }

  private applyMoves(moves: Map<string, { dx: number; dy: number }>, label: string) {
    this.editElements(
      [...moves.keys()],
      (el) => {
        const m = moves.get(el.id)!;
        el.x = r2(el.x + m.dx);
        el.y = r2(el.y + m.dy);
      },
      { label },
    );
  }

  // ---------------------------------------------------------------------------
  // Clipboard (ED-03): JSON fragment, works across templates and tabs.

  private clipboardPayload(ids: string[]): ClipboardPayload | null {
    const els = this.container.value.elements.filter((e) => ids.includes(e.id));
    if (!els.length) return null;
    const assets: NonNullable<LabelTemplate['assets']> = {};
    const all = this.template.value.assets ?? {};
    walkElements(els, (el) => {
      if (el.type === 'image' && el.props.src.startsWith('asset:')) {
        const k = el.props.src.slice(6);
        if (all[k]) assets[k] = all[k];
      }
    });
    const c = this.container.value;
    const shifted = deepClone(els).map((e) => ({ ...e, x: e.x + c.origin.x, y: e.y + c.origin.y }));
    return { kind: CLIPBOARD_KIND, version: '1.0', elements: shifted, assets };
  }

  copy(): string | null {
    const p = this.clipboardPayload(this.selection.value);
    if (!p) return null;
    this.clipboard = p;
    this.pasteCount = 0;
    const text = JSON.stringify(p);
    try {
      void navigator.clipboard?.writeText(text).catch(() => undefined);
    } catch {
      /* clipboard unavailable */
    }
    return text;
  }

  cut() {
    if (this.copy()) this.deleteSelection();
  }

  duplicate() {
    const p = this.clipboardPayload(this.selection.value);
    if (p) this.pastePayload(p, 2);
  }

  /** Paste from a JSON string (system clipboard) or the internal clipboard. */
  paste(text?: string): boolean {
    let p: ClipboardPayload | null = null;
    if (text) {
      try {
        const v = JSON.parse(text) as ClipboardPayload;
        if (v && v.kind === CLIPBOARD_KIND && Array.isArray(v.elements)) p = v;
      } catch {
        /* not ours */
      }
    }
    p ??= this.clipboard;
    if (!p) return false;
    if (this.readonly) {
      this.pasteCount++;
      this.pastePayload(p, 2 * this.pasteCount);
      return true;
    }
    const droppedAt = this.imageSourcesDropped;
    const inserted = this.pastePayload(p, 2 * (this.pasteCount + 1));
    if (!inserted && this.imageSourcesDropped > droppedAt) return false;
    this.pasteCount++;
    return true;
  }

  async pasteFromSystem(): Promise<boolean> {
    try {
      const text = await navigator.clipboard?.readText();
      if (text) {
        const droppedAt = this.imageSourcesDropped;
        if (this.paste(text)) return true;
        // The system clipboard was a designer payload whose images were refused.
        // Do not fall through to the internal clipboard.
        if (this.imageSourcesDropped > droppedAt) return false;
      }
    } catch {
      /* permission denied */
    }
    return this.paste();
  }

  private pastePayload(p: ClipboardPayload, offset: number): number {
    if (this.readonly) return 0;
    const c = this.container.value;
    const els = deepClone(p.elements).map((e) => ({ ...e, x: r2(e.x - c.origin.x + offset), y: r2(e.y - c.origin.y + offset), locked: undefined }));
    for (const e of els) delete (e as Partial<LabelElement>).locked;
    const missing = Object.entries(p.assets ?? {}).filter(([k]) => !this.template.value.assets?.[k]);
    const accepted: [string, Asset][] = [];
    for (const [k, v] of missing) {
      if (!v.data) {
        accepted.push([k, v]);
        continue;
      }
      try {
        const { mime } = assertImagePayload(v.data);
        accepted.push([k, { ...v, type: 'image', mime }]);
      } catch (e) {
        this.toast(`图片资源 ${k} 未粘贴：${e instanceof Error ? e.message : String(e)}`, 'error');
      }
    }
    let inserted: LabelElement[] = [];
    if (accepted.length) {
      this.history.begin('粘贴');
      this.edit((d) => {
        d.assets ??= {};
        for (const [k, v] of accepted) d.assets[k] = v;
      });
      inserted = this.insertElements(els);
      if (!inserted.length) this.history.rollback();
      else this.history.commit();
      this.syncFlags();
    } else inserted = this.insertElements(els);
    return inserted.length;
  }

  // ---------------------------------------------------------------------------
  // Selection and scope

  setSelection(ids: string[]) {
    const same = ids.length === this.selection.value.length && ids.every((id, i) => id === this.selection.value[i]);
    if (same) return;
    this.selection.value = ids;
    if (this.editingId.value && !ids.includes(this.editingId.value)) this.exitTextEdit();
    if (ids.length) this.ui.rightTab = 'props';
    this.events.emit('selectionChange', { ids, elements: this.selectedElements.value });
  }

  toggleSelection(id: string) {
    const s = this.selection.value;
    this.setSelection(s.includes(id) ? s.filter((x) => x !== id) : [...s, id]);
  }

  selectAll() {
    this.setSelection(this.container.value.elements.filter((e) => !e.locked && !e.hidden).map((e) => e.id));
  }

  enterList(listId: string, section: SectionName = 'row') {
    const list = findList(this.template.value, listId);
    if (!list) return;
    if (!list.props[section]) {
      if (section === 'row') return;
      this.edit(
        (d) => {
          const l = findList(d, listId)!;
          l.props[section] = { height: l.props.rowHeight, elements: [] };
        },
        { label: section === 'header' ? '添加表头' : '添加表尾' },
      );
    }
    this.exitTextEdit();
    this.selection.value = [];
    this.scope.value = { listId, section };
    this.events.emit('selectionChange', { ids: [], elements: [] });
  }

  enterStack(id: string) {
    if (!findStack(this.template.value, id)) return;
    this.exitTextEdit();
    this.selection.value = [];
    this.scope.value = { stackId: id };
    this.events.emit('selectionChange', { ids: [], elements: [] });
  }

  /** Leave the current list section or stack and select its container. */
  exitScope() {
    const sc = this.scope.value;
    if (!sc) return;
    const id = isStackScope(sc) ? sc.stackId : sc.listId;
    this.exitTextEdit();
    this.scope.value = null;
    this.selection.value = [id];
    this.events.emit('selectionChange', { ids: [id], elements: this.selectedElements.value });
  }

  exitList() {
    this.exitScope();
  }

  /**
   * Select an element wherever it lives (issue list navigation): a top-level element or container after
   * leaving the current scope; a stack child after entering that stack. Elements elsewhere are left alone.
   */
  focusElement(id: string): boolean {
    const t = this.template.value;
    if (t.elements.some((e) => e.id === id)) {
      if (this.scope.value) this.exitScope();
      this.setSelection([id]);
      return true;
    }
    const stack = t.elements.find((e): e is StackElement => e.type === 'stack' && e.props.elements.some((c) => c.id === id));
    if (!stack) return false;
    const sc = this.scope.value;
    if (!(isStackScope(sc) && sc.stackId === stack.id)) this.enterStack(stack.id);
    this.setSelection([id]);
    return true;
  }

  /** Ids already used where new elements land: whole template in a stack, the section otherwise. */
  private takenIds(c: ContainerInfo): Set<string> {
    return c.stack ? collectIds(this.template.value.elements) : collectIds(c.elements);
  }

  /** Wrap top-level elements into a stack sized to their bounding box. Returns the stack id. */
  /** Why `ids` cannot be grouped into a stack right now, or null when they can (read-only is left to callers). */
  groupIntoStackBlocker(ids: string[]): string | null {
    const allowed = this.options.features?.elements;
    if (allowed && !allowed.includes('stack')) return '当前设置未启用纵向排列';
    const scope = this.scope.value;
    if (scope) return isStackScope(scope) ? '正在编辑纵向排列，请先退出再组成新的纵向排列' : '正在编辑列表，请先退出列表编辑再组成纵向排列';
    const picked = this.template.value.elements.filter((e) => ids.includes(e.id));
    if (!picked.length || picked.length !== new Set(ids).size) return '请先选择要组成纵向排列的元素';
    if (picked.some((e) => e.type === 'list' || e.type === 'stack')) return '选中的元素里有列表或纵向排列，不能组成纵向排列';
    return null;
  }

  groupIntoStack(ids: string[]): string | null {
    if (this.readonly) return null;
    const blocked = this.groupIntoStackBlocker(ids);
    if (blocked) {
      this.toast(blocked, 'error');
      return null;
    }
    const picked = this.template.value.elements.filter((e) => ids.includes(e.id));
    const box = unionRects(picked.map((e) => boundsOf(e)))!;
    const taken = collectIds(this.template.value.elements);
    const stack = createElement('stack', { x: 0, y: 0 }, taken, this.fonts.defaultFamily) as StackElement;
    stack.x = r2(box.x);
    stack.y = r2(box.y);
    stack.width = Math.max(MIN_SIZE, r2(box.w));
    stack.height = Math.max(MIN_SIZE, r2(box.h));
    const origin = { x: stack.x, y: stack.y };
    // The layout checks each child's §8A.2 extent in dots against the bottom edge, and a line's coverage or a
    // rotated frame can reach past the mm bounds: grow until every child fits, so grouping alone removes no
    // child that printed before.
    const dpi = templateDpi(this.template.value);
    const bottom = Math.max(
      ...picked.map((e) => {
        const f = stackChildExtent({ ...e, x: r2(e.x - origin.x), y: r2(e.y - origin.y) }, origin, dpi);
        return f.top + f.h;
      }),
    );
    while (mmToDots(stack.y + stack.height, dpi) < bottom) stack.height = r2(stack.height + 0.01);
    const set = new Set(picked.map((e) => e.id));
    let at = 0;
    this.template.value.elements.forEach((e, i) => {
      if (set.has(e.id)) at = i;
    });
    this.edit(
      (d) => {
        const kids = d.elements.filter((e) => set.has(e.id));
        for (const k of kids) {
          k.x = r2(k.x - origin.x);
          k.y = r2(k.y - origin.y);
        }
        stack.props.elements = deepClone(kids);
        const after = d.elements.slice(at + 1).filter((e) => !set.has(e.id));
        const before = d.elements.slice(0, at + 1).filter((e) => !set.has(e.id));
        d.elements.splice(0, d.elements.length, ...before, stack, ...after);
      },
      { label: '组成纵向排列' },
    );
    this.setSelection([stack.id]);
    return stack.id;
  }

  /**
   * Replace a stack by its children, restoring page coordinates. The stack's own hidden / printable /
   * visibleIf / showOn carry over to each child, so a child stays hidden, unprinted or conditional where the
   * stack made it so. Returns the child ids.
   */
  ungroupStack(id: string): string[] {
    if (this.readonly || this.scope.value) return [];
    const stack = findStack(this.template.value, id);
    if (!stack) return [];
    const ids = stack.props.elements.map((e) => e.id);
    const conflicts: string[] = [];
    const kids = deepClone(stack.props.elements);
    for (const k of kids) {
      k.x = r2(k.x + stack.x);
      k.y = r2(k.y + stack.y);
      if (!inheritStackSettings(stack, k)) conflicts.push(k.id);
    }
    this.edit(
      (d) => {
        const s = findStack(d, id);
        if (s) d.elements.splice(d.elements.indexOf(s), 1, ...kids);
      },
      { label: '解散纵向排列' },
    );
    this.setSelection(ids);
    if (conflicts.length) this.toast(`${conflicts.join('、')} 的“分页时显示”与纵向排列不同，已保留子元素自己的设置`);
    return ids;
  }

  startTextEdit(id: string) {
    const el = this.container.value.elements.find((e) => e.id === id);
    if (!el || el.type !== 'text' || el.locked || this.readonly) return;
    this.setSelection([id]);
    this.editingId.value = id;
  }

  exitTextEdit() {
    if (this.editingId.value) {
      this.editingId.value = null;
      this.history.seal();
    }
  }

  // ---------------------------------------------------------------------------
  // Variables and data

  /** Path to insert for a variable, relative to the current scope (list rows use the alias). */
  bindingPath(path: string): string {
    const c = this.container.value;
    if (c.list && c.section === 'row') {
      const src = c.list.props.source;
      const alias = c.list.props.itemAlias ?? 'item';
      if (path.startsWith(src + '[].')) return alias + '.' + path.slice(src.length + 3);
    }
    return path.replace(/\[\]/g, '[0]');
  }

  /** Bind a variable: replace content of the selected element, or create a text element. */
  bindVariable(path: string, field: VariableField, at?: Point) {
    if (this.readonly) return;
    if (field.type === 'list') {
      this.insertListForGroup(path, field, at);
      return;
    }
    const expr = `{{${this.bindingPath(path)}}}`;
    const sel = this.selectedElements.value;
    if (!at && sel.length === 1 && !sel[0].locked) {
      const el = sel[0];
      if (el.type === 'text' || el.type === 'barcode' || el.type === 'qrcode') {
        this.setProp([el.id], ['props', 'content'], expr, '绑定变量');
        this.history.seal();
        return;
      }
      if (el.type === 'image' && this.allowsImageVariable()) {
        this.setProp([el.id], ['props', 'src'], expr, '绑定变量');
        this.history.seal();
        return;
      }
    }
    const type: ElementType = field.type === 'image' ? 'image' : 'text';
    if (type === 'image' && !this.allowsImageVariable()) {
      this.toast(imageSourceBlockedMessage(['variable']), 'error');
      return;
    }
    const el = this.addElement(type, at, { select: false });
    if (!el) return;
    if (el.type === 'text') this.setProp([el.id], ['props', 'content'], expr, '绑定变量');
    else if (el.type === 'image') this.setProp([el.id], ['props', 'src'], expr, '绑定变量');
    this.history.seal();
    this.setSelection([el.id]);
  }

  /** Create a list element whose row shows the group's fields as columns. */
  insertListForGroup(path: string, group: VariableField, at?: Point) {
    if (this.scope.value) {
      this.toast(isStackScope(this.scope.value) ? STACK_NEST_MSG : LIST_NEST_MSG, 'error');
      return;
    }
    const t = this.template.value;
    const m = t.page.margin ?? {};
    const width = r2(t.page.width - (m.left ?? 0) - (m.right ?? 0));
    const fields = (group.fields ?? []).filter((f) => f.type !== 'list' && f.type !== 'object' && f.type !== 'image').slice(0, 4);
    const rowH = 4;
    const family = this.fonts.defaultFamily;
    const weights = fields.map((_, i) => (i === 0 ? 2 : 1));
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let x = 0;
    const cells: TextElement[] = [];
    const headers: TextElement[] = [];
    fields.forEach((f, i) => {
      const w = i === fields.length - 1 ? r2(width - x) : r2((width * weights[i]) / total);
      const numeric = f.type === 'number';
      cells.push({
        id: `c_${f.key}`.replace(/[^A-Za-z0-9_.-]/g, '_'),
        type: 'text',
        x,
        y: 0,
        width: w,
        height: rowH,
        props: { content: `{{item.${f.key}}}`, font: { family, size: 8 }, vAlign: 'middle', align: numeric ? 'right' : 'left', overflow: 'ellipsis' },
      });
      headers.push({
        id: `h_${f.key}`.replace(/[^A-Za-z0-9_.-]/g, '_'),
        type: 'text',
        x,
        y: 0,
        width: w,
        height: rowH,
        props: { content: f.label ?? f.key, font: { family, size: 8, weight: 700 }, vAlign: 'middle', align: numeric ? 'right' : 'left', overflow: 'ellipsis' },
      });
      x = r2(x + w);
    });
    const rows = 3;
    const height = rowH * (rows + 1);
    const list: ListElement = {
      id: uniqueId('list', collectIds(this.template.value.elements)),
      type: 'list',
      name: group.label ?? group.key,
      x: m.left ?? 0,
      y: at ? r2(clamp(at.y - height / 2, 0, t.page.height - height)) : r2(Math.max(0, (t.page.height - height) / 2)),
      width,
      height,
      props: {
        source: path.replace(/\[\]$/, ''),
        itemAlias: 'item',
        direction: 'vertical',
        rowHeight: rowH,
        overflow: 'truncate',
        header: { height: rowH, elements: headers },
        row: { elements: cells },
        rowSeparator: { thickness: 0.125, style: 'dashed' },
        truncateIndicator: { content: '… 共 {{$count}} 项', font: { family, size: 8 }, align: 'left' },
      },
    };
    this.insertElements([list]);
  }

  setVariables(vars: VariableField[]) {
    this.variables.value = vars;
    this.renderVersion.value++;
  }

  setHostData(data: unknown) {
    this.hostData.value = data;
    if (data !== undefined) this.dataSource.value = 'host';
    this.renderVersion.value++;
  }

  setManualData(text: string): boolean {
    this.manualData.value = text;
    try {
      if (text.trim()) JSON.parse(text);
      this.manualDataError.value = '';
      this.dataSource.value = 'manual';
      this.renderVersion.value++;
      return true;
    } catch (e) {
      this.manualDataError.value = e instanceof Error ? e.message : String(e);
      return false;
    }
  }

  setDataSource(s: DataSource) {
    this.dataSource.value = s;
    this.renderVersion.value++;
  }

  now(): Date {
    return this.env.now?.() ?? new Date();
  }

  /** Expression scope used by the design view: first record, first perItem item, page 1. */
  designScope(warn?: (w: Warning) => void): EvalScope {
    const data = this.testData.value;
    const root = Array.isArray(data) ? (data[0] ?? {}) : (data ?? {});
    let locals: Record<string, unknown> | undefined;
    const db = this.template.value.dataBinding;
    if (db?.mode === 'perItem' && db.source) {
      try {
        const r = resolvePath(parsePathString(db.source).segments, { data: root });
        if (Array.isArray(r) && r.length) locals = { [db.itemAlias ?? 'item']: r[0] };
      } catch {
        /* invalid source path: reported by validation */
      }
    }
    return { data: root, locals, system: { $now: toRfc3339(this.now()), $page: 1, $pages: 1, $copy: 1 }, warn };
  }

  // ---------------------------------------------------------------------------
  // Guides (stored in template.extensions["labelkit.designer"])

  private editGuides(fn: (g: Guides) => void, label: string) {
    this.edit(
      (d) => {
        d.extensions ??= {};
        const ext = ((d.extensions[EXT_KEY] as Record<string, unknown>) ??= {});
        const g = ((ext.guides as Guides) ??= { x: [], y: [] });
        g.x ??= [];
        g.y ??= [];
        fn(g);
      },
      { label },
    );
  }

  addGuide(axis: 'x' | 'y', pos: number): number {
    let idx = -1;
    this.editGuides((g) => {
      g[axis].push(r2(pos));
      idx = g[axis].length - 1;
    }, '添加参考线');
    return idx;
  }

  moveGuide(axis: 'x' | 'y', idx: number, pos: number) {
    this.editGuides((g) => {
      if (idx < g[axis].length) g[axis][idx] = r2(pos);
    }, '移动参考线');
  }

  removeGuide(axis: 'x' | 'y', idx: number) {
    this.editGuides((g) => {
      g[axis].splice(idx, 1);
    }, '删除参考线');
  }

  // ---------------------------------------------------------------------------
  // View

  get scale(): number {
    return this.view.zoom * PX_PER_MM;
  }

  zoomAt(zoom: number, sx = this.view.width / 2, sy = this.view.height / 2) {
    const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    const mx = (sx - this.view.panX) / this.scale;
    const my = (sy - this.view.panY) / this.scale;
    this.view.zoom = z;
    this.view.panX = sx - mx * this.scale;
    this.view.panY = sy - my * this.scale;
  }

  zoomStep(dir: 1 | -1) {
    const steps = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
    const z = this.view.zoom;
    const next = dir > 0 ? (steps.find((s) => s > z + 1e-6) ?? MAX_ZOOM) : ([...steps].reverse().find((s) => s < z - 1e-6) ?? MIN_ZOOM);
    this.zoomAt(next);
  }

  fit() {
    const { width, height } = this.view;
    if (!width || !height) return;
    const p = this.template.value.page;
    const pad = 48;
    const z = clamp(Math.min((width - pad * 2) / (p.width * PX_PER_MM), (height - pad * 2) / (p.height * PX_PER_MM)), MIN_ZOOM, MAX_ZOOM);
    this.view.zoom = z;
    this.center();
  }

  actualSize() {
    this.view.zoom = 1;
    this.center();
  }

  center() {
    const p = this.template.value.page;
    this.view.panX = (this.view.width - p.width * this.scale) / 2;
    this.view.panY = (this.view.height - p.height * this.scale) / 2;
  }

  screenToPage(sx: number, sy: number): Point {
    return { x: (sx - this.view.panX) / this.scale, y: (sy - this.view.panY) / this.scale };
  }

  pageToScreen(x: number, y: number): Point {
    return { x: this.view.panX + x * this.scale, y: this.view.panY + y * this.scale };
  }

  // ---------------------------------------------------------------------------
  // Import / export / validation

  async importJson(text: string): Promise<boolean> {
    try {
      const { template, notes } = importTemplate(text);
      const id = template.meta?.id;
      const store = this.library.store;
      if (store && id) {
        let existing: LabelTemplate | null;
        try {
          existing = await store.get(id);
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          this.showDialog('导入失败', `无法确认「我的模板」里是否已有 ${id}：${message}`);
          this.events.emit('error', { message, error: e });
          return false;
        }
        if (existing) {
          const choice = await this.chooseDialog('模板已存在', `「我的模板」里已经有编号 ${id} 的模板。要覆盖，还是另存为新编号？`, [
            { id: 'cancel', label: '取消' },
            { id: 'rename', label: '另存为新编号' },
            { id: 'overwrite', label: '覆盖', primary: true },
          ]);
          if (choice !== 'overwrite' && choice !== 'rename') return false;
          if (choice === 'rename') {
            const next = newId('tpl');
            template.meta = { ...template.meta, id: next };
            notes.push(`已改用新编号 ${next}，避免覆盖已有模板`);
          } else notes.push('保存后会覆盖「我的模板」里的同编号模板');
        }
      }
      this.setTemplate(template, { jpegNotice: false });
      const jpeg = this.noteJpegPreview(template);
      if (jpeg) notes.push(jpeg);
      const { missing } = this.library.templateContract(template);
      this.events.emit('import', { template, notes, missingVariables: missing });
      // The JPEG sentence is the non-modal notice (and the event), not another dialog.
      const details = [...notes.filter((n) => n !== jpeg), ...missing.map((p) => `缺少变量：${p}（当前系统未定义，打印时为空）`)];
      if (details.length) this.showDialog('导入完成', '模板已导入，请检查以下事项：', details);
      else this.toast('模板已导入');
      return true;
    } catch (e) {
      const err = e as Error & { errors?: Array<{ path: string; message: string }> };
      this.showDialog('导入失败', err.message, err.errors?.slice(0, 30).map((x) => `${x.path || '/'}：${x.message}`));
      this.events.emit('error', { message: err.message, error: e });
      return false;
    }
  }

  /**
   * The face CSS would pick for this request, after faces that already failed are set aside.
   * A loading result means the caller must not draw with another weight or a fallback family yet.
   */
  loadingFaceFor(family: string, weight: number, italic: boolean, seen = new Set<string>()): FontFaceState | null {
    if (!family || seen.has(family)) return null;
    seen.add(family);
    const faces = this.fontFaces.value.filter((f) => f.family === family);
    const follow = () => {
      for (const fb of this.fonts.fallbackChain(family)) {
        const hit = this.loadingFaceFor(fb, weight, italic, seen);
        if (hit) return hit;
      }
      return null;
    };
    if (!faces.length) return follow();
    const style = italic ? 'italic' : 'normal';
    const styled = faces.filter((f) => f.style === style);
    const pool = (styled.length ? styled : faces).filter((f) => f.status !== 'failed');
    if (!pool.length) return follow();
    const pick = pickWeight(pool, weight);
    return pick.status === 'loading' ? pick : null;
  }

  private fontRequestsOf(els: LabelElement[], scopes: EvalScope[]): { family: string; weight: number; italic: boolean; text: string }[] {
    const out: { family: string; weight: number; italic: boolean; text: string }[] = [];
    const shown = (src: string | undefined) => {
      const raw = src ?? '';
      if (!raw.includes('{{')) return raw;
      // No labels are drawn when the record list is empty, so there is no glyph to wait for.
      if (!scopes.length) return '';
      let text = '';
      for (const scope of scopes) {
        try {
          text += renderTemplate(raw, scope);
        } catch {
          text += raw;
        }
      }
      return text;
    };
    // An omitted font or weight is the default family at 400, which is what the renderer uses.
    const add = (f: { family?: string; weight?: number; italic?: boolean } | undefined, text: string) => {
      out.push({ family: f?.family || this.fonts.defaultFamily, weight: f?.weight ?? 400, italic: !!f?.italic, text });
    };
    walkElements(els, (el) => {
      if (el.type === 'text') add(el.props.font, shown(el.props.content));
      // humanReadable defaults to shown, in the default family at 8pt / weight 400.
      if (el.type === 'barcode' && el.props.humanReadable?.show !== false) add(el.props.humanReadable?.font, shown(el.props.content));
      if (el.type === 'list' && el.props.truncateIndicator?.font) add(el.props.truncateIndicator.font, shown(el.props.truncateIndicator.content));
    });
    return out;
  }

  /**
   * A character missing from the face CSS already picked still has to wait for the
   * fallback weight `glyphFace` would use. Drawing it with a lighter face that
   * happens to be loaded is the bug this avoids.
   */
  private fallbackGlyphLoading(r: { family: string; weight: number; italic: boolean; text: string }): boolean {
    const face = this.fonts.matchFace(r.family, r.weight, r.italic);
    if (!face || !r.text) return false;
    let missing = false;
    for (const ch of r.text) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && !face.hasGlyph(cp)) {
        missing = true;
        break;
      }
    }
    if (!missing) return false;
    for (const fb of this.fonts.fallbackChain(r.family)) {
      if (this.loadingFaceFor(fb, r.weight, r.italic)) return true;
    }
    return false;
  }

  private requestPending(r: { family: string; weight: number; italic: boolean; text: string }): boolean {
    return !!this.loadingFaceFor(r.family, r.weight, r.italic) || this.fallbackGlyphLoading(r);
  }

  private requestData(t: LabelTemplate): unknown {
    return t === this.template.value ? this.testData.value : sampleDataFromVariables(t.variableSchema ?? []);
  }

  /**
   * Scopes for text that output will actually draw. The canvas uses `designScope`
   * (first record only). Print, preview, and `renderLocal` follow `renderLabel`:
   * every array record, the perItem item, and `$now`.
   */
  private outputScopes(t: LabelTemplate, data: unknown): EvalScope[] {
    return recordEvalScopes(t, data, { now: toRfc3339(this.now()) }).map((r) => r.scope);
  }

  /** True when `el` (or a list child) needs a face that has not finished loading. */
  elementFontLoading(el: LabelElement): boolean {
    return this.fontRequestsOf([el], [this.designScope()]).some((r) => this.requestPending(r));
  }

  /** True when the template needs a face that has not finished loading. */
  usesLoadingFont(t: LabelTemplate = this.template.value): boolean {
    return this.fontRequestsOf(t.elements, this.outputScopes(t, this.requestData(t))).some((r) => this.requestPending(r));
  }

  private outputFontsReady(t: LabelTemplate, data: unknown): boolean {
    const status = this.fontState.status;
    if (status === 'idle' || status === 'error') return false;
    if (status === 'loading' && this.fontFaces.value.length === 0) return false;
    return !this.fontRequestsOf(t.elements, this.outputScopes(t, data)).some((r) => this.requestPending(r));
  }

  /** Mark faces that never settled so the next export uses the failure fallback. */
  abandonLoadingFaces(): void {
    const pending = this.fontFaces.value.filter((f) => f.status === 'loading');
    if (!pending.length) return;
    const failed = new Set(pending.map((f) => `${f.family}\0${f.weight}\0${f.style}`));
    this.fontFaces.value = this.fontFaces.value.map((f) => {
      if (!failed.has(`${f.family}\0${f.weight}\0${f.style}`)) return f;
      const next: FontFaceState = { ...f, status: 'failed', error: '字体加载超时' };
      this.reportFontLoad(next);
      return next;
    });
    const n = this.fontFaces.value.filter((f) => f.status === 'failed').length;
    if (this.fonts.isEmpty()) {
      this.fontState.status = 'error';
      this.fontState.message = '字体全部加载失败，文字无法渲染';
    } else {
      if (this.fontState.status === 'loading') this.fontState.status = 'ready';
      this.fontState.message = `${n} 个字体文件加载失败`;
    }
    this.renderVersion.value++;
  }

  /**
   * Resolves when every face the template needs has settled (loaded, mismatched, or failed).
   * Render, export, and print call this so they never emit a fallback for a face
   * that is merely slow. Omit `t` to follow the template the editor has now,
   * including edits made while this wait is in progress. Pass `data` when output
   * will render that value instead of the editor sample (`renderLocal`).
   */
  async whenOutputFonts(t?: LabelTemplate, data?: unknown): Promise<void> {
    const pinnedData = arguments.length >= 2;
    const start = Date.now();
    for (;;) {
      if (this.fontState.status === 'error') throw new Error(this.fontState.message || '字体全部加载失败，文字无法渲染');
      const current = t ?? this.template.value;
      const payload = pinnedData ? data : this.requestData(current);
      if (this.outputFontsReady(current, payload)) return;
      if (Date.now() - start > this.fontWaitMs) {
        this.abandonLoadingFaces();
        throw new Error('字体加载超时，已停止输出以免用尚未加载的字重');
      }
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  /** Resolves when every manifest face has settled, or the load failed. */
  async whenFontsSettled(): Promise<void> {
    const start = Date.now();
    for (;;) {
      const status = this.fontState.status;
      if (status === 'error') return;
      const faces = this.fontFaces.value;
      if (status !== 'idle' && faces.length > 0 && faces.every((f) => f.status !== 'loading')) return;
      if (Date.now() - start > this.fontWaitMs) {
        this.abandonLoadingFaces();
        throw new Error('字体加载超时');
      }
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  usedFontRefs(t: LabelTemplate): FontRef[] {
    const fams = new Set<string>();
    walkElements(t.elements, (el) => {
      if (el.type === 'text') fams.add(el.props.font.family);
      if (el.type === 'barcode' && el.props.humanReadable?.font) fams.add(el.props.humanReadable.font.family);
      if (el.type === 'list' && el.props.truncateIndicator?.font) fams.add(el.props.truncateIndicator.font.family);
    });
    const existing = new Map((t.fonts ?? []).map((f) => [f.family, f]));
    const out: FontRef[] = [];
    for (const fam of fams) {
      const d = this.fonts.descriptors().find((x) => x.family === fam);
      if (d)
        out.push({
          family: d.family,
          ...(d.displayName ? { displayName: d.displayName } : {}),
          faces: d.faces.map((f) => ({ weight: f.weight, style: f.style ?? 'normal', ...(f.sha256 ? { sha256: f.sha256 } : {}) })),
          ...(d.fallback?.length ? { fallback: d.fallback } : {}),
        });
      else if (existing.has(fam)) out.push(existing.get(fam)!);
    }
    return out;
  }

  /**
   * Template prepared for saving/export: timestamps, required variables, font fingerprints,
   * and only the assets an image still references. The live template keeps every asset so undo works.
   */
  exportTemplate(): LabelTemplate {
    const t = deepClone(this.template.value);
    ensureSchemaVersion(t);
    const assets = referencedAssets(t);
    if (assets) t.assets = assets;
    t.meta = { ...(t.meta ?? {}), updatedAt: toRfc3339(this.now(), 0).replace('+00:00', 'Z'), generator: GENERATOR, requiredVariables: referencedVariables(t) };
    if (this.variables.value.length) t.variableSchema = deepClone(this.variables.value);
    const used = this.usedFontRefs(t);
    const kept = [...(t.fonts ?? [])];
    const have = new Set(kept.map((f) => f.family));
    for (const f of used) if (!have.has(f.family)) kept.push(f);
    t.fonts = kept;
    return t;
  }

  exportTestBundle(extra?: Record<string, Uint8Array>): Uint8Array {
    const template = this.exportTemplate();
    const bytes = buildTestBundle({ template, data: this.testData.value, extra, printerName: this.printer.value?.name });
    this.events.emit('export', { kind: 'testBundle', template });
    return bytes;
  }

  validate(): Issue[] {
    const issues = validateTemplate(this.template.value, {
      variables: this.effectiveVariables.value.length ? this.effectiveVariables.value : undefined,
      maxPrintWidthDots: this.printer.value?.maxPrintWidthDots,
    });
    const seen = new Set(issues.map((i) => `${i.code}|${i.elementId ?? ''}|${i.message}`));
    for (const w of this.renderWarnings.value) {
      const level: Issue['level'] = w.code === 'barcode-invalid' || w.code === 'expression-error' || w.code === 'image-load-failed' || w.code === 'render-error' ? 'error' : 'warning';
      const k = `${w.code}|${w.elementId ?? ''}|${w.message}`;
      if (seen.has(k)) continue;
      seen.add(k);
      issues.push({ level, code: w.code, message: w.message, elementId: w.elementId });
    }
    this.events.emit('validate', { issues });
    return issues;
  }

  reportRenderWarnings(ws: Warning[]) {
    this.renderWarnings.value = ws;
    if (this.fontState.status !== 'ready') return;
    for (const p of this.fontReport.value.problems) {
      if (p.kind === 'failed') continue;
      const key = `${p.kind}|${p.family}|${p.weight ?? ''}|${p.localSha256 ?? ''}`;
      if (this.reportedFonts.has(key)) continue;
      this.reportedFonts.add(key);
      this.events.emit('fontMissing', { family: p.family, message: p.message, kind: p.kind, elementIds: p.elementIds });
    }
  }

  /** Report a manifest face that failed to load or does not match its fingerprint. */
  reportFontLoad(f: FontFaceState) {
    const key = `load|${f.family}|${f.weight}|${f.status}`;
    if (this.reportedFonts.has(key)) return;
    this.reportedFonts.add(key);
    if (f.status === 'failed') this.events.emit('fontMissing', { family: f.family, message: `字体 ${f.family} ${f.weight} 加载失败：${f.error}`, kind: 'failed' });
    else if (f.status === 'mismatch')
      this.events.emit('fontMissing', { family: f.family, message: `字体 ${f.family} ${f.weight} 文件指纹与清单不一致（清单 ${f.expectedSha256?.slice(0, 12)}…，实际 ${f.actualSha256?.slice(0, 12)}…），排版可能与打印端不同`, kind: 'fingerprint' });
  }

  resetFontReports() {
    this.reportedFonts.clear();
  }

  /** FT-05: families the template uses but the designer cannot provide, and fingerprint drift. */
  private computeFontReport(): FontReport {
    void this.renderVersion.value;
    const t = this.template.value;
    const usage = new Map<string, string[]>();
    const use = (fam: string | undefined, id: string) => {
      const f = fam || this.fonts.defaultFamily;
      const ids = usage.get(f) ?? [];
      if (!ids.includes(id)) ids.push(id);
      usage.set(f, ids);
    };
    walkElements(t.elements, (el) => {
      if (el.type === 'text') use(el.props.font.family, el.id);
      if (el.type === 'barcode' && el.props.humanReadable?.show !== false && el.props.humanReadable?.font) use(el.props.humanReadable.font.family, el.id);
      if (el.type === 'list' && el.props.truncateIndicator?.font) use(el.props.truncateIndicator.font.family, el.id);
    });
    const problems: FontProblem[] = [];
    if (this.fontState.status !== 'ready') return { usage, problems };
    for (const [family, ids] of usage) {
      // A face that is still downloading is not a missing font. Wait, don't fall back yet.
      if (this.fontFaces.value.some((f) => f.family === family && f.status === 'loading') && !this.fonts.hasFamily(family)) continue;
      if (this.fonts.hasFamily(family)) continue;
      const usedFamily = this.fonts.fallbackChain(family).find((f) => this.fonts.hasFamily(f));
      problems.push({ kind: 'missing', family, usedFamily, elementIds: ids, message: usedFamily ? `字体 ${family} 未注册，已回退到 ${usedFamily}` : `字体 ${family} 未注册，且没有可用的回退字体` });
    }
    for (const fr of t.fonts ?? []) {
      const ids = usage.get(fr.family);
      if (!ids || !this.fonts.hasFamily(fr.family)) continue;
      for (const fc of fr.faces ?? []) {
        const face = this.fonts.matchFace(fr.family, fc.weight, fc.style === 'italic');
        if (!fc.sha256 || !face?.sha256 || face.weight !== fc.weight || face.sha256 === fc.sha256) continue;
        problems.push({
          kind: 'fingerprint',
          family: fr.family,
          weight: fc.weight,
          templateSha256: fc.sha256,
          localSha256: face.sha256,
          elementIds: ids,
          message: `字体 ${fr.family} ${fc.weight} 与模板记录的指纹不一致（模板 ${fc.sha256.slice(0, 12)}…，本机 ${face.sha256.slice(0, 12)}…），换行和字宽可能与设计时不同`,
        });
      }
    }
    for (const f of this.fontFaces.value)
      if (f.status === 'failed') problems.push({ kind: 'failed', family: f.family, weight: f.weight, elementIds: usage.get(f.family) ?? [], message: `字体 ${f.family} ${f.weight} 加载失败：${f.error}` });
    return { usage, problems };
  }

  async save(): Promise<boolean> {
    if (this.options.features?.save === false) return false;
    this.exitTextEdit();
    const savedVersion = this.history.version;
    const template = this.exportTemplate();
    const results = this.events.emit('save', { template });
    try {
      const values = await Promise.all(results);
      if (values.some((v) => v === false)) return false;
      if (this.history.version === savedVersion) this.markSaved();
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.toast(`保存失败：${message}`, 'error');
      this.events.emit('error', { message, error: e });
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Page settings

  setPageSize(width: number, height: number) {
    this.edit(
      (d) => {
        d.page.width = r2(width);
        d.page.height = r2(height);
        d.page.orientation = width >= height ? 'landscape' : 'portrait';
      },
      { label: '修改标签尺寸', key: 'page-size' },
    );
    this.fitSoon();
  }

  swapOrientation() {
    const p = this.template.value.page;
    this.setPageSize(p.height, p.width);
    this.history.seal();
  }

  resolveUrl(src: string): string {
    return this.options.assets?.resolveUrl?.(src) ?? src;
  }

  // ---------------------------------------------------------------------------
  // UI helpers

  /**
   * Desktop handles and no floating toolbar.
   * In `auto`, that is the switch itself (device or the user's click), so a finger does not turn visuals on.
   * Host `desktop` still follows the pointer; host `touch` does not.
   */
  forcesDesktopVisuals(): boolean {
    const layout = this.options.layout;
    if (layout === 'touch' || layout === 'desktop') return false;
    return !this.ui.coarse;
  }

  /** Round handles and the floating selection toolbar. */
  usesTouchVisuals(): boolean {
    if (this.forcesDesktopVisuals()) return false;
    return this.ui.touch || this.ui.coarse;
  }

  /**
   * Accepted for compatibility. The editing canvas is always smooth.
   * `mode`, a storage argument, and any previously stored choice are ignored.
   */
  setRenderMode(mode: RenderMode, store?: Storage) {
    void mode;
    void store;
    this.ui.renderMode = 'smooth';
  }

  toast(message: string, kind: 'info' | 'error' = 'info') {
    this.ui.toast = { message, kind, at: Date.now() };
  }

  dismissNotice() {
    this.ui.notice = null;
  }

  showDialog(title: string, message: string, details?: string[]) {
    // Closing a choice here used to resolve it with `ok`, and importJson treated that as cancel.
    if (this.dialogWait) {
      this.dialogQueue.push({ title, message, details });
      return;
    }
    // A choice handler may await before calling showDialog. By then the flush has already
    // displayed the next queued dialog; put it back so this dialog can go first.
    this.rememberShownQueueDialog();
    this.ui.dialog = { title, message, details };
  }

  /** Resolves with the chosen action id. Closing the backdrop resolves `cancel`. */
  chooseDialog(title: string, message: string, actions: DialogAction[], details?: string[]): Promise<string> {
    if (this.dialogWait) {
      const wait = this.dialogWait;
      this.dialogWait = null;
      wait('cancel');
    }
    this.rememberShownQueueDialog();
    return new Promise((resolve) => {
      this.dialogWait = resolve;
      this.ui.dialog = { title, message, details, actions };
    });
  }

  closeDialog(id = 'ok') {
    const wait = this.dialogWait;
    this.dialogWait = null;
    this.dialogFromQueue = false;
    this.ui.dialog = null;
    wait?.(id);
    this.scheduleDialogFlush();
  }

  /** Drop queued dialogs. Does not resolve a choice that is still open. Called from `destroy()`. */
  discardDialogQueue() {
    this.dialogQueue.length = 0;
    this.dialogFromQueue = false;
  }

  /** A dialog taken off the queue is showing; a replacement must not lose it. */
  private rememberShownQueueDialog() {
    if (!this.dialogFromQueue || !this.ui.dialog) return;
    const { title, message, details } = this.ui.dialog;
    this.dialogQueue.unshift({ title, message, details });
    this.dialogFromQueue = false;
  }

  /** Show the next queued dialog only once the choice (and any dialog it opened) has closed. */
  private scheduleDialogFlush() {
    if (this.dialogFlushQueued) return;
    this.dialogFlushQueued = true;
    queueMicrotask(() => {
      this.dialogFlushQueued = false;
      if (this.dialogWait || this.ui.dialog || !this.dialogQueue.length) return;
      const next = this.dialogQueue.shift()!;
      this.dialogFromQueue = true;
      this.ui.dialog = next;
    });
  }

  setMode(mode: DesignerMode) {
    this.exitTextEdit();
    this.mode.value = mode;
    if (mode === 'preview') this.ui.previewOpen = true;
  }

  sectionRect(listId: string, section: SectionName): Rect | null {
    const list = findList(this.template.value, listId);
    if (!list || !list.props[section]) return null;
    const g = sectionGeometry(list, section);
    return { x: g.origin.x, y: g.origin.y, w: g.size.w, h: g.size.h };
  }
}
