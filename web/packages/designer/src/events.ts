import type { DesignerEventName } from './types';

/** DOM and Vue events emitted by the designer. Listen on the element itself; they do not bubble. */
export const DESIGNER_DOM_EVENTS: DesignerEventName[] = [
  'ready',
  'change',
  'dirtyChange',
  'save',
  'selectionChange',
  'elementAdd',
  'elementRemove',
  'templateCreateFromPreset',
  'import',
  'export',
  'fontMissing',
  'jpegPreviewNotice',
  'validate',
  'error',
];
