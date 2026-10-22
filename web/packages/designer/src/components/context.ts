import { inject, type InjectionKey } from 'vue';
import type { Editor } from '../editor/editor';

export const EDITOR_KEY: InjectionKey<Editor> = Symbol('label-designer-editor');

export function useEditor(): Editor {
  const ed = inject(EDITOR_KEY);
  if (!ed) throw new Error('label designer editor not provided');
  return ed;
}
