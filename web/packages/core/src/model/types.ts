// TypeScript view of spec/schema/label-template-1.0.json. Unknown fields are
// allowed everywhere (index signatures) and must be preserved on round-trip.

export type Rotation = 0 | 90 | 180 | 270;
export type ElementType = 'text' | 'image' | 'barcode' | 'qrcode' | 'line' | 'rect' | 'list' | 'stack';

export interface FontSpec {
  family: string;
  size: number;
  weight?: number;
  italic?: boolean;
  [k: string]: unknown;
}

export interface TextProps {
  content: string;
  font: FontSpec;
  underline?: boolean;
  strikethrough?: boolean;
  letterSpacing?: number;
  lineHeight?: number;
  align?: 'left' | 'center' | 'right' | 'justify';
  vAlign?: 'top' | 'middle' | 'bottom';
  overflow?: 'wrap' | 'ellipsis' | 'shrink' | 'clip';
  minFontSize?: number;
  maxLines?: number;
  padding?: number;
  reverse?: boolean;
  [k: string]: unknown;
}

export interface ImageProps {
  src: string;
  fit?: 'contain' | 'cover' | 'fill' | 'none';
  dither?: 'none' | 'floyd-steinberg' | 'ordered';
  threshold?: number;
  invert?: boolean;
  [k: string]: unknown;
}

export type Symbology = 'code128' | 'code39' | 'ean13' | 'ean8' | 'upca';

export interface BarcodeProps {
  symbology: Symbology;
  content: string;
  moduleWidth?: number;
  ratio?: number;
  checksum?: boolean;
  barHeight?: number;
  quietZone?: boolean;
  align?: 'left' | 'center' | 'right';
  humanReadable?: {
    show?: boolean;
    position?: 'bottom' | 'top';
    font?: FontSpec;
    gap?: number;
    [k: string]: unknown;
  };
  [k: string]: unknown;
}

export interface QrcodeProps {
  content: string;
  ecLevel?: 'L' | 'M' | 'Q' | 'H';
  version?: number;
  moduleSize?: number;
  quietZone?: number;
  encoding?: 'utf8' | 'gbk';
  [k: string]: unknown;
}

export type LineStyle = 'solid' | 'dashed' | 'dotted';

export interface LineProps {
  x2: number;
  y2: number;
  thickness?: number;
  style?: LineStyle;
  dash?: [number, number];
  [k: string]: unknown;
}

export interface RectProps {
  borderWidth?: number;
  fill?: 'none' | 'black' | 'white';
  radius?: number;
  [k: string]: unknown;
}

export interface ListSection {
  height?: number;
  elements: LabelElement[];
  [k: string]: unknown;
}

export interface ListProps {
  source: string;
  itemAlias?: string;
  direction?: 'vertical';
  rowHeight: number;
  overflow?: 'truncate' | 'paginate';
  header?: ListSection;
  row: ListSection;
  footer?: ListSection;
  rowSeparator?: { thickness?: number; style?: LineStyle; [k: string]: unknown };
  truncateIndicator?: { content: string; font: FontSpec; align?: 'left' | 'center' | 'right'; [k: string]: unknown };
  [k: string]: unknown;
}

export interface StackProps {
  elements: LabelElement[];
  [k: string]: unknown;
}

interface ElementBase<T extends ElementType, P> {
  id: string;
  type: T;
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: Rotation;
  locked?: boolean;
  hidden?: boolean;
  printable?: boolean;
  visibleIf?: string;
  showOn?: 'all' | 'firstPage' | 'lastPage';
  renderHint?: 'bitmap' | 'native';
  extensions?: Record<string, unknown>;
  props: P;
  [k: string]: unknown;
}

export type TextElement = ElementBase<'text', TextProps>;
export type ImageElement = ElementBase<'image', ImageProps>;
export type BarcodeElement = ElementBase<'barcode', BarcodeProps>;
export type QrcodeElement = ElementBase<'qrcode', QrcodeProps>;
export type LineElement = ElementBase<'line', LineProps>;
export type RectElement = ElementBase<'rect', RectProps>;
export type ListElement = ElementBase<'list', ListProps>;
export type StackElement = ElementBase<'stack', StackProps>;

export type LabelElement =
  | TextElement
  | ImageElement
  | BarcodeElement
  | QrcodeElement
  | LineElement
  | RectElement
  | ListElement
  | StackElement;

export type VariableType = 'string' | 'number' | 'boolean' | 'date' | 'datetime' | 'image' | 'list' | 'object';

export interface VariableField {
  key: string;
  label?: string;
  type: VariableType;
  sample?: unknown;
  format?: string;
  description?: string;
  fields?: VariableField[];
  [k: string]: unknown;
}

export interface FontRef {
  family: string;
  displayName?: string;
  faces?: Array<{ weight: number; style?: 'normal' | 'italic'; sha256?: string }>;
  fallback?: string[];
  [k: string]: unknown;
}

export interface Asset {
  type: 'image';
  mime?: string;
  name?: string;
  data?: string;
  url?: string;
  width?: number;
  height?: number;
  [k: string]: unknown;
}

export interface Margin {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface PageSettings {
  width: number;
  height: number;
  orientation?: 'portrait' | 'landscape';
  printDirection?: 0 | 180;
  margin?: Margin;
  media?: { type?: 'gap' | 'blackmark' | 'continuous'; gap?: number; offset?: number; [k: string]: unknown };
  columns?: { count?: number; gap?: number; leftOffset?: number; [k: string]: unknown };
  background?: null | { src: string; opacity?: number };
  [k: string]: unknown;
}

export interface PrintProfile {
  dpi?: 203 | 300 | 600;
  language?: 'tspl';
  renderMode?: 'bitmap' | 'native';
  density?: number;
  speed?: number;
  copies?: number;
  threshold?: number;
  [k: string]: unknown;
}

export interface TemplateMeta {
  id?: string;
  name?: string;
  description?: string;
  version?: string;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
  generator?: string;
  origin?: { libraryId: string; templateId: string; version?: string };
  requiredVariables?: string[];
  minPrintWidth?: number;
  [k: string]: unknown;
}

export interface LabelTemplate {
  $schema?: string;
  schemaVersion: string;
  meta?: TemplateMeta;
  unit?: 'mm';
  page: PageSettings;
  printProfile?: PrintProfile;
  dataBinding?: { mode?: 'single' | 'perItem'; source?: string; itemAlias?: string; copies?: string; [k: string]: unknown };
  variableSchema?: VariableField[];
  fonts?: FontRef[];
  assets?: Record<string, Asset>;
  elements: LabelElement[];
  extensions?: Record<string, unknown>;
  [k: string]: unknown;
}
