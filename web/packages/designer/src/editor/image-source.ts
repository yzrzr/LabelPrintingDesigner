import { childElementLists, ExprError, hasInterpolation, type LabelElement } from '@labelkit/core';

/** Host switches for who may assign an image source. Omitted or `true` keeps the source. */
export interface ImageSourceOptions {
  url?: boolean;
  variable?: boolean;
}

export type ImageSourceKind = 'empty' | 'asset' | 'variable' | 'url';
export type ImageSourceToggle = 'url' | 'variable';

/**
 * `asset:` is an embedded upload. A complete `{{…}}` template is a variable.
 * An unclosed `{{` does not parse. It is not a variable: `https://x/{{id` is a URL,
 * so typing it cannot throw. A string that then starts with `asset:` stays an asset.
 */
export function imageSourceKind(src: string): ImageSourceKind {
  const s = src.trim();
  if (!s) return 'empty';
  if (hasVariable(s)) return 'variable';
  if (s.startsWith('asset:')) return 'asset';
  return 'url';
}

/** True only for a complete interpolation. A parse error is an unfinished `{{`, not a variable. */
function hasVariable(src: string): boolean {
  try {
    return hasInterpolation(src);
  } catch (e) {
    if (e instanceof ExprError) return false;
    throw e;
  }
}

export function allowsImageUrl(sources?: ImageSourceOptions): boolean {
  return sources?.url !== false;
}

export function allowsImageVariable(sources?: ImageSourceOptions): boolean {
  return sources?.variable !== false;
}

/** Which switch blocks assigning `src`, or null when the assignment is allowed. */
export function imageSourceBlocked(src: string, sources?: ImageSourceOptions): ImageSourceToggle | null {
  const kind = imageSourceKind(src);
  if (kind === 'url' && !allowsImageUrl(sources)) return 'url';
  if (kind === 'variable' && !allowsImageVariable(sources)) return 'variable';
  return null;
}

export function imageSourceBlockedMessage(kinds: ImageSourceToggle[]): string {
  const url = kinds.includes('url');
  const variable = kinds.includes('variable');
  if (url && variable) return '宿主已关闭用 URL 或变量作为图片来源';
  if (url) return '宿主已关闭用 URL 作为图片来源';
  return '宿主已关闭用变量作为图片来源';
}

const LIST_SECTIONS = ['header', 'row', 'footer'] as const;

/** Drop image elements whose source the host turned off. List shells stay; their children are filtered. */
export function withoutDisallowedImageSources(
  elements: LabelElement[],
  sources?: ImageSourceOptions,
): { elements: LabelElement[]; blocked: ImageSourceToggle[] } {
  const blocked: ImageSourceToggle[] = [];
  const visit = (els: LabelElement[]): LabelElement[] => {
    const out: LabelElement[] = [];
    for (const el of els) {
      if (el.type === 'image') {
        const why = imageSourceBlocked(el.props.src, sources);
        if (why) {
          blocked.push(why);
          continue;
        }
      } else if (el.type === 'list') {
        for (const key of LIST_SECTIONS) {
          const sec = el.props[key];
          if (sec) sec.elements = visit(sec.elements);
        }
      } else if (el.type === 'stack') {
        el.props.elements = visit(el.props.elements);
      }
      out.push(el);
    }
    return out;
  };
  return { elements: visit(elements), blocked };
}

function eachImage(el: unknown, fn: (id: string, src: string) => void) {
  if (!el || typeof el !== 'object') return;
  const node = el as LabelElement;
  if (node.type === 'image') {
    if (typeof node.props?.src === 'string') fn(node.id, node.props.src);
    return;
  }
  for (const children of childElementLists(node)) for (const child of children) eachImage(child, fn);
}

/**
 * Sources that `after` would newly assign. An image already carrying the same
 * disallowed src is left alone, including one nested in a list section.
 */
export function introducedImageSourceBlocks(
  before: LabelElement,
  after: LabelElement,
  sources?: ImageSourceOptions,
): ImageSourceToggle[] {
  const prior = new Map<string, string>();
  eachImage(before, (id, src) => prior.set(id, src));
  const blocked: ImageSourceToggle[] = [];
  eachImage(after, (id, src) => {
    if (prior.get(id) === src) return;
    const why = imageSourceBlocked(src, sources);
    if (why) blocked.push(why);
  });
  return blocked;
}

const LINK_LINE = /^[a-z][a-z0-9+.-]*:\S+$/i;

/** First whole-line URL in a `text/uri-list` or `text/plain` drop. Comments (`#…`) are skipped. */
export function imageLinkFromDrop(uriList: string, plain: string): string | null {
  for (const raw of `${uriList ?? ''}\n${plain ?? ''}`.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (!LINK_LINE.test(line)) continue;
    if (imageSourceKind(line) === 'url') return line;
  }
  return null;
}

/**
 * Dragover should call preventDefault when the canvas will handle the drop.
 * A link is handled only so a disabled URL source can reject it. While URL
 * sources are allowed, a bare link is left to the browser, as before.
 */
export function shouldAcceptExternalDrop(types: { includes(value: string): boolean }, allowUrl: boolean): boolean {
  if (types.includes('application/x-labelkit')) return true;
  if (allowUrl) return false;
  return types.includes('text/uri-list') || types.includes('text/plain');
}

/** Message to show when a dropped link must not become an image, or null to ignore the drop. */
export function rejectDroppedImageLink(uriList: string, plain: string, allowUrl: boolean): string | null {
  const link = imageLinkFromDrop(uriList, plain);
  if (!link || allowUrl) return null;
  return imageSourceBlockedMessage(['url']);
}
