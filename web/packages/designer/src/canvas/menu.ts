import type { ContextMenuItem, Editor } from '../editor/editor';
import type { Point } from '../editor/geometry';
import { isStackScope } from '../editor/scope';

function exitItem(ed: Editor, id: string): ContextMenuItem {
  const label = isStackScope(ed.scope.value) ? '退出纵向排列编辑' : '退出列表编辑';
  return { id, label, shortcut: 'Esc', run: () => ed.exitScope() };
}

/**
 * Grouping into a stack is offered at the top level for a selection without list or stack. Locked elements
 * can be grouped and stay locked inside the stack.
 */
export function canGroupIntoStack(ed: Editor): boolean {
  const sel = ed.selectedElements.value;
  const allowed = ed.options.features?.elements;
  if (allowed && !allowed.includes('stack')) return false;
  return !ed.scope.value && sel.length > 0 && sel.every((e) => e.type !== 'list' && e.type !== 'stack');
}

/** Same items for right click and touch long-press (TC-05). */
export function buildContextMenu(ed: Editor, _at: Point): ContextMenuItem[] {
  const sel = ed.selectedElements.value;
  const ro = ed.readonly;
  const items: ContextMenuItem[] = [];
  const sep = (id: string): ContextMenuItem => ({ id, label: '', separator: true });
  if (!sel.length) {
    items.push(
      { id: 'paste', label: '粘贴', shortcut: 'Ctrl+V', disabled: ro, run: () => void ed.pasteFromSystem() },
      { id: 'selectAll', label: '全选', shortcut: 'Ctrl+A', run: () => ed.selectAll() },
    );
    if (ed.scope.value) items.push(sep('s0'), exitItem(ed, 'exitList'));
    return items;
  }
  const ids = sel.map((e) => e.id);
  const allLocked = sel.every((e) => e.locked);
  const single = sel.length === 1 ? sel[0] : null;
  if (single?.type === 'text') items.push({ id: 'editText', label: '编辑文字', disabled: ro || !!single.locked, run: () => ed.startTextEdit(single.id) });
  if (single?.type === 'list') items.push({ id: 'editList', label: '编辑列表内容', disabled: ro, run: () => ed.enterList(single.id, 'row') });
  if (single?.type === 'stack') {
    items.push(
      { id: 'editStack', label: '编辑纵向排列', disabled: ro, run: () => ed.enterStack(single.id) },
      { id: 'ungroupStack', label: '解散纵向排列', disabled: ro || !!single.locked, run: () => void ed.ungroupStack(single.id) },
    );
  } else if (canGroupIntoStack(ed)) {
    items.push({ id: 'groupStack', label: '组成纵向排列', disabled: ro, run: () => void ed.groupIntoStack(ids) });
  }
  items.push(
    { id: 'cut', label: '剪切', shortcut: 'Ctrl+X', disabled: ro || allLocked, run: () => ed.cut() },
    { id: 'copy', label: '复制', shortcut: 'Ctrl+C', run: () => ed.copy() },
    { id: 'paste', label: '粘贴', shortcut: 'Ctrl+V', disabled: ro, run: () => void ed.pasteFromSystem() },
    { id: 'duplicate', label: '复制一份', shortcut: 'Ctrl+D', disabled: ro, run: () => ed.duplicate() },
    { id: 'delete', label: '删除', shortcut: 'Delete', danger: true, disabled: ro || allLocked, run: () => ed.deleteSelection() },
    sep('s1'),
    { id: 'front', label: '置于顶层', disabled: ro, run: () => ed.reorder(ids, 'front') },
    { id: 'forward', label: '上移一层', disabled: ro, run: () => ed.reorder(ids, 'forward') },
    { id: 'backward', label: '下移一层', disabled: ro, run: () => ed.reorder(ids, 'backward') },
    { id: 'back', label: '置于底层', disabled: ro, run: () => ed.reorder(ids, 'back') },
    sep('s2'),
    { id: 'rotate', label: '顺时针旋转 90°', disabled: ro || sel.every((e) => e.type === 'line' || e.type === 'list' || e.type === 'stack'), run: () => ed.rotate(ids, 90) },
    { id: 'lock', label: allLocked ? '解锁' : '锁定', disabled: ro, run: () => ed.toggleFlag(ids, 'locked') },
    { id: 'hide', label: '隐藏', disabled: ro, run: () => ed.toggleFlag(ids, 'hidden') },
  );
  if (ed.scope.value) items.push(sep('s3'), exitItem(ed, 'exitList'));
  return items;
}
