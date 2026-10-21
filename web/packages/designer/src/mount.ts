import { createApp, type App } from 'vue';
import Designer from './components/Designer.vue';
import { loadEditorFonts, loadImageGray } from './editor/browser';
import { Editor } from './editor/editor';
import css from './styles.css?inline';
import type { DesignerOptions } from './types';

export const DESIGNER_CSS: string = css;

export interface Mounted {
  editor: Editor;
  app: App;
  root: ShadowRoot | HTMLElement;
  unmount(): void;
}

const DOC_STYLE_ID = 'labelkit-designer-style';

function injectStyle(root: ShadowRoot | HTMLElement) {
  if (root instanceof ShadowRoot) {
    const style = document.createElement('style');
    style.textContent = css;
    root.appendChild(style);
    return;
  }
  if (document.getElementById(DOC_STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = DOC_STYLE_ID;
  style.textContent = css;
  document.head.appendChild(style);
}

/**
 * Mount the designer into `target`. With `shadow` (default) a shadow root isolates the
 * designer's styles from the host page and vice versa.
 */
export function mountDesigner(target: HTMLElement, options: DesignerOptions = {}, opts: { shadow?: boolean; editor?: Editor } = {}): Mounted {
  const useShadow = opts.shadow !== false;
  const root: ShadowRoot | HTMLElement = useShadow ? (target.shadowRoot ?? target.attachShadow({ mode: 'open' })) : target;
  injectStyle(root);
  const el = document.createElement('div');
  el.className = 'ld-host';
  root.appendChild(el);
  const editor = opts.editor ?? new Editor(options, { loadImage: loadImageGray });
  const app = createApp(Designer, { editor });
  app.config.errorHandler = (err) => {
    console.error('[label-designer]', err);
    editor.events.emit('error', { message: err instanceof Error ? err.message : String(err), error: err });
  };
  app.mount(el);
  if (editor.fontState.status === 'idle') void loadEditorFonts(editor);
  return {
    editor,
    app,
    root,
    unmount() {
      app.unmount();
      el.remove();
      if (root instanceof ShadowRoot) root.querySelectorAll('style').forEach((s) => s.remove());
    },
  };
}
