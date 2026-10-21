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
  VariableField,
} from '@labelkit/core';

type Patch = ChangeEvent<LabelTemplate>['patches'][number];

export type DesignerMode = 'design' | 'preview' | 'readonly';

export interface DesignerOptions {
  mode?: DesignerMode;
  template?: LabelTemplate;
  /** Variable groups injected by the host (VariableField tree; top level = groups). */
  variables?: VariableField[];
  /** Test data supplied by the host (object = one record, array = several). */
  sampleData?: unknown;
  unit?: DisplayUnit;
  /** Control density; `auto` uses `(any-pointer: coarse)`. */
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
  features?: {
    elements?: ElementType[];
    panels?: { layers?: boolean; variables?: boolean; data?: boolean };
    shortcuts?: boolean;
    allowCreate?: boolean;
    allowDelete?: boolean;
    /** Show the save button / Ctrl+S (emits `save`). Default true. */
    save?: boolean;
  };
  assets?: {
    /** Upload an image and return its URL; default: embed as a data URL asset. */
    uploadImage?: (file: File) => Promise<string>;
    resolveUrl?: (url: string) => string;
  };
}

export interface DesignerEvents {
  ready: { template: LabelTemplate };
  change: { template: LabelTemplate; patches: Patch[]; source: 'edit' | 'undo' | 'redo' | 'reset' };
  dirtyChange: { dirty: boolean };
  save: { template: LabelTemplate };
  selectionChange: { ids: string[]; elements: LabelElement[] };
  elementAdd: { elements: LabelElement[] };
  elementRemove: { ids: string[] };
  templateCreateFromPreset: { template: LabelTemplate; preset: SizePreset | null };
  import: { template: LabelTemplate; notes: string[] };
  export: { kind: 'template' | 'testBundle' | 'png'; template: LabelTemplate };
  fontMissing: { family: string; message: string };
  validate: { issues: Issue[] };
  error: { message: string; error?: unknown };
}

export type DesignerEventName = keyof DesignerEvents;
