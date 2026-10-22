// Undo/redo over the JSON template with Immer patches (requirements ED-01).
import { applyPatches, enablePatches, produceWithPatches, type Draft, type Patch } from 'immer';

enablePatches();

export interface HistoryEntry {
  patches: Patch[];
  inverse: Patch[];
  label?: string;
  /** Consecutive edits with the same key within `coalesceMs` merge into one step. */
  key?: string;
  time: number;
}

export interface ChangeEvent<T> {
  state: T;
  patches: Patch[];
  label?: string;
  source: 'edit' | 'undo' | 'redo' | 'reset';
}

export interface HistoryOptions {
  limit?: number;
  coalesceMs?: number;
}

export class History<T extends object> {
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private txn: { base: T; patches: Patch[]; inverse: Patch[]; label?: string } | null = null;
  private listeners = new Set<(e: ChangeEvent<T>) => void>();
  readonly limit: number;
  readonly coalesceMs: number;
  /** Increments on every change (cache key). */
  version = 0;
  /** Top undo entry when last saved (null = empty stack); undefined = no clean state reachable. */
  private savedMark: HistoryEntry | null | undefined = null;

  constructor(public state: T, opts: HistoryOptions = {}) {
    this.limit = opts.limit ?? 200;
    this.coalesceMs = opts.coalesceMs ?? 800;
  }

  onChange(fn: (e: ChangeEvent<T>) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: ChangeEvent<T>) {
    for (const l of this.listeners) l(e);
  }

  get canUndo() {
    return this.past.length > 0 && !this.txn;
  }
  get canRedo() {
    return this.future.length > 0 && !this.txn;
  }
  /** True unless undo/redo has returned to the state of the last markSaved(). */
  get dirty() {
    if (this.txn && this.state !== this.txn.base) return true;
    return this.top() !== this.savedMark;
  }

  private top(): HistoryEntry | null {
    return this.past[this.past.length - 1] ?? null;
  }
  get undoDepth() {
    return this.past.length;
  }

  markSaved() {
    if (!this.txn) this.savedMark = this.top();
  }

  /** Treat the current state as unsaved (e.g. a template restored from a draft). */
  markUnsaved() {
    this.savedMark = undefined;
  }

  reset(state: T) {
    this.state = state;
    this.past = [];
    this.future = [];
    this.txn = null;
    this.version++;
    this.savedMark = null;
    this.emit({ state, patches: [{ op: 'replace', path: [], value: state }], source: 'reset' });
  }

  /** Apply a mutation. `key` enables coalescing of repeated property edits. */
  update(recipe: (draft: Draft<T>) => void, opts: { label?: string; key?: string } = {}): boolean {
    const [next, patches, inverse] = produceWithPatches(this.state, recipe);
    if (!patches.length) return false;
    this.state = next as T;
    this.version++;
    if (this.txn) {
      this.txn.patches.push(...patches);
      this.txn.inverse.unshift(...inverse);
    } else {
      this.push({ patches, inverse, label: opts.label, key: opts.key, time: Date.now() });
    }
    this.emit({ state: this.state, patches, label: opts.label, source: 'edit' });
    return true;
  }

  /** Start a transaction (e.g. a drag): all updates until commit() form one undo step. */
  begin(label?: string) {
    if (this.txn) return;
    this.txn = { base: this.state, patches: [], inverse: [], label };
  }

  commit() {
    const t = this.txn;
    if (!t) return;
    this.txn = null;
    if (t.patches.length) this.push({ patches: t.patches, inverse: t.inverse, label: t.label, time: Date.now() });
  }

  /** Abort a transaction and restore the state before begin(). */
  rollback() {
    const t = this.txn;
    if (!t) return;
    this.txn = null;
    if (!t.patches.length) return;
    this.state = t.base;
    this.version++;
    this.emit({ state: this.state, patches: t.inverse, source: 'undo' });
  }

  get inTransaction() {
    return !!this.txn;
  }

  private push(entry: HistoryEntry) {
    const last = this.past[this.past.length - 1];
    const merge = entry.key && last && last !== this.savedMark && last.key === entry.key && entry.time - last.time < this.coalesceMs;
    if (merge && last) {
      last.patches = [...last.patches, ...entry.patches];
      last.inverse = [...entry.inverse, ...last.inverse];
      last.time = entry.time;
    } else {
      this.past.push(entry);
      if (this.past.length > this.limit) this.past.shift();
    }
    this.future = [];
  }

  /** Close the coalescing window so the next edit becomes a new step. */
  seal() {
    const last = this.past[this.past.length - 1];
    if (last) last.key = undefined;
  }

  undo(): boolean {
    if (!this.canUndo) return false;
    const e = this.past.pop()!;
    this.state = applyPatches(this.state, e.inverse) as T;
    this.future.push(e);
    this.version++;
    this.emit({ state: this.state, patches: e.inverse, label: e.label, source: 'undo' });
    return true;
  }

  redo(): boolean {
    if (!this.canRedo) return false;
    const e = this.future.pop()!;
    this.state = applyPatches(this.state, e.patches) as T;
    this.past.push(e);
    this.version++;
    this.emit({ state: this.state, patches: e.patches, label: e.label, source: 'redo' });
    return true;
  }
}
