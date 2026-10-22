import { inject, type InjectionKey, type Ref } from 'vue';
import type { Editor } from '../editor/editor';

export const EDITOR_KEY: InjectionKey<Editor> = Symbol('label-designer-editor');

/** Layer inside `.ld-root` but outside `.ld-toolbar`, for popovers that must escape the toolbar scrollport. */
export const FLOAT_LAYER_KEY: InjectionKey<Ref<HTMLElement | null>> = Symbol('label-designer-float-layer');

export function useEditor(): Editor {
  const ed = inject(EDITOR_KEY);
  if (!ed) throw new Error('label designer editor not provided');
  return ed;
}
