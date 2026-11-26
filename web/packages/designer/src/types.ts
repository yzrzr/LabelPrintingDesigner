import type {
  ChangeEvent,
  DisplayUnit,
  ElementType,
  FontDescriptor,
  FontManifest,
  Issue,
  LabelElement,
  LabelTemplate,
  PrinterPreset,
  SizePreset,
  TemplateCatalog,
  TemplateRef,
  VariableField,
} from '@labelkit/core';

type Patch = ChangeEvent<LabelTemplate>['patches'][number];

export type DesignerMode = 'design' | 'preview' | 'readonly';

/** Summary row of a user template ("我的模板"). */
export interface UserTemplateInfo {
  id: string;
  name: string;
  updatedAt?: string;
  size?: { width: number; height: number };
  origin?: { libraryId: string; templateId: string; version?: string };
}

/**
 * Where "我的模板" live. The standalone page uses IndexedDB (`createIndexedDbStore`); an embedding
 * host can implement this against its own backend. Templates are keyed by `meta.id`.
 */
export interface UserTemplateStore {
  list(): Promise<UserTemplateInfo[]>;
  get(id: string): Promise<LabelTemplate | null>;
  save(t: LabelTemplate): Promise<UserTemplateInfo | void>;
  remove(id: string): Promise<void>;
}

/** Imported library packs (TL-12). */
export interface CatalogStore {
  listCatalogs(): Promise<TemplateCatalog[]>;
  saveCatalog(c: TemplateCatalog): Promise<void>;
  removeCatalog(libraryId: string): Promise<void>;
}

export interface TemplateLibraryOptions {
  catalogs?: TemplateCatalog[];
  /** Called when the library opens (and on refresh); results are merged with `catalogs`. */
  loadCatalogs?: () => Promise<TemplateCatalog[]>;
  /** Load a library template that has no inline `template`; default: fetch `ref.url`. */
  loadTemplate?: (ref: TemplateRef) => Promise<LabelTemplate>;
  /** Show the built-in sample library (default true). */
  showBuiltin?: boolean;
  /** "我的模板" storage; omit to hide the section. */
  userTemplates?: UserTemplateStore;
  /** Where imported library packs are kept; omit to disable pack import. */
  catalogStore?: CatalogStore;
  /** Templates that do not fit the current printer: flag them (default) or hide them (TL-07). */
  unfitPrinter?: 'hint' | 'hide';
  /** TL-10 permissions for "我的模板". */
  allowRename?: boolean;
  allowCopy?: boolean;
  allowDelete?: boolean;
  allowSaveAs?: boolean;
  /** Offer "保存为共享模板" and hand the template to the host. */
  saveShared?: (t: LabelTemplate) => Promise<void>;
}

export interface DesignerOptions {
  mode?: DesignerMode;
  template?: LabelTemplate;
  /** Variable groups injected by the host (VariableField tree; top level = groups). */
  variables?: VariableField[];
  /** Test data supplied by the host (object = one record, array = several). */
  sampleData?: unknown;
  unit?: DisplayUnit;
  /**
   * Control density.
   * `touch` / `desktop` are fixed by the host and hide the toolbar switch.
   * `auto` (default) follows `(any-pointer: coarse)` until the user toggles that switch for this page.
   * The switch is not stored. While it is off, a finger or pen keeps desktop visuals and the larger hit area.
   */
  layout?: 'auto' | 'desktop' | 'touch';
  presets?: {
    sizes?: SizePreset[];
    printers?: PrinterPreset[];
    /** Size for new labels; default 60×40 mm. */
    defaultSize?: { width: number; height: number };
    printerId?: string;
  };
  fonts?: {
    manifest?: FontManifest | FontDescriptor[];
    /** Same manifest file the Go side uses (fonts/manifest.json). */
    manifestUrl?: string;
    /** Base URL for relative face URLs; default: the document base URL. */
    baseUrl?: string;
    defaultFamily?: string;
    /** Verify face sha256 against the manifest (default true). */
    verify?: boolean;
  };
  templateLibrary?: TemplateLibraryOptions;
  features?: {
    elements?: ElementType[];
    panels?: { layers?: boolean; variables?: boolean; data?: boolean; library?: boolean; fonts?: boolean };
    shortcuts?: boolean;
    allowCreate?: boolean;
    allowDelete?: boolean;
    /** Show the save button / Ctrl+S (emits `save`). Default true. */
    save?: boolean;
    /**
     * Non-modal notice when a loaded template still embeds a JPEG (preview is approximate).
     * Default true. `false` hides the notice; the `jpegPreviewNotice` event still fires.
     */
    jpegPreviewNotice?: boolean;
    /**
     * Page-settings「数据绑定」section: 出纸方式, 明细数据源, and copies per record.
     * Omitted or `true` shows it. `false` removes the whole section, title and spacing included.
     * The template's `dataBinding` is left unchanged and still drives preview, export, and print.
     * Set before mount, like the other feature flags. Passed on `options`, not as an HTML attribute.
     * Distinct from `panels.data` (the test-data panel) and from a list element's own data source.
     */
    dataBinding?: boolean;
    /**
     * Which sources a user may assign to an image element. Omitted fields stay allowed.
     * `url`: an address typed, pasted, duplicated, or dropped (http(s), data:, blob:, or any other
     * non-empty string that is not `asset:` and not a complete `{{variable}}`). An unclosed `{{`
     * is a URL and does not throw. `false` hides that field.
     * `variable`: a complete `{{variable}}` from the properties picker or the variables panel. `false` removes it.
     * The same switches apply to images nested in a list: `updateElement` and `setProp` refuse a newly assigned source.
     * Upload stays available either way (`assets.uploadImage`, or an embedded `asset:`).
     * Images that already use a turned-off source are not rewritten; preview, export, and print keep them.
     * Set before mount, on `options`, not as an HTML attribute.
     */
    imageSources?: {
      url?: boolean;
      variable?: boolean;
    };
  };
  assets?: {
    /** Upload an image and return its URL; default: embed as a data URL asset. */
    uploadImage?: (file: File) => Promise<string>;
    resolveUrl?: (url: string) => string;
  };
}

export interface PresetSource {
  libraryId: string;
  templateId: string;
  version?: string;
  /** Required variables the host does not define (TL-06). */
  missingVariables: string[];
}

export interface DesignerEvents {
  ready: { template: LabelTemplate };
  change: { template: LabelTemplate; patches: Patch[]; source: 'edit' | 'undo' | 'redo' | 'reset' };
  dirtyChange: { dirty: boolean };
  save: { template: LabelTemplate };
  selectionChange: { ids: string[]; elements: LabelElement[] };
  elementAdd: { elements: LabelElement[] };
  elementRemove: { ids: string[] };
  /** New template from a size preset (`preset`) or a library template (`source`). */
  templateCreateFromPreset: { template: LabelTemplate; preset: SizePreset | null; source?: PresetSource };
  import: { template: LabelTemplate; notes: string[]; missingVariables?: string[] };
  export: { kind: 'template' | 'testBundle' | 'png'; template: LabelTemplate };
  fontMissing: { family: string; message: string; kind?: 'missing' | 'failed' | 'fingerprint'; elementIds?: string[] };
  /**
   * A loaded template still embeds a JPEG, so preview is only approximate.
   * Fired once per designer, on a microtask, whether or not the notice is shown.
   */
  jpegPreviewNotice: { message: string };
  validate: { issues: Issue[] };
  error: { message: string; error?: unknown };
}

export type DesignerEventName = keyof DesignerEvents;
