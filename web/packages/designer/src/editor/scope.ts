import type { LabelElement, LabelTemplate, ListElement, ListSection } from '@labelkit/core';
import type { Point } from './geometry';

export type SectionName = 'header' | 'row' | 'footer';

/** Editing inside a list section (row template, header or footer). */
export interface ListScope {
  listId: string;
  section: SectionName;
}

export interface ContainerInfo {
  elements: LabelElement[];
  /** Page mm of the container's (0, 0). */
  origin: Point;
  size: { w: number; h: number };
  list?: ListElement;
  section?: SectionName;
}

export function findList(t: LabelTemplate, id: string): ListElement | undefined {
  const el = t.elements.find((e) => e.id === id);
  return el && el.type === 'list' ? el : undefined;
}

export function sectionGeometry(list: ListElement, section: SectionName): { origin: Point; size: { w: number; h: number } } {
  const p = list.props;
  const hh = p.header?.height ?? 0;
  const fh = p.footer?.height ?? 0;
  switch (section) {
    case 'header':
      return { origin: { x: list.x, y: list.y }, size: { w: list.width, h: hh } };
    case 'footer':
      return { origin: { x: list.x, y: list.y + list.height - fh }, size: { w: list.width, h: fh } };
    default:
      return { origin: { x: list.x, y: list.y + hh }, size: { w: list.width, h: p.rowHeight } };
  }
}

export function sectionOf(list: ListElement, section: SectionName): ListSection | undefined {
  return list.props[section];
}

export function containerInfo(t: LabelTemplate, scope: ListScope | null): ContainerInfo {
  if (scope) {
    const list = findList(t, scope.listId);
    const sec = list && sectionOf(list, scope.section);
    if (list && sec) {
      const g = sectionGeometry(list, scope.section);
      return { elements: sec.elements, origin: g.origin, size: g.size, list, section: scope.section };
    }
  }
  return { elements: t.elements, origin: { x: 0, y: 0 }, size: { w: t.page.width, h: t.page.height } };
}

/** Mutable element array of the scope inside an Immer draft. */
export function draftElements(draft: LabelTemplate, scope: ListScope | null): LabelElement[] | null {
  if (!scope) return draft.elements;
  const list = findList(draft, scope.listId);
  const sec = list && sectionOf(list, scope.section);
  return sec ? sec.elements : null;
}
