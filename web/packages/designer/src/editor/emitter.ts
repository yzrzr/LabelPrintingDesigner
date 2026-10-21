export class Emitter<E extends Record<string, unknown>> {
  private handlers = new Map<keyof E, Set<(payload: never) => unknown>>();

  on<K extends keyof E>(name: K, fn: (payload: E[K]) => unknown): () => void {
    let set = this.handlers.get(name);
    if (!set) this.handlers.set(name, (set = new Set()));
    set.add(fn as (payload: never) => unknown);
    return () => this.off(name, fn);
  }

  off<K extends keyof E>(name?: K, fn?: (payload: E[K]) => unknown) {
    if (!name) this.handlers.clear();
    else if (!fn) this.handlers.delete(name);
    else this.handlers.get(name)?.delete(fn as (payload: never) => unknown);
  }

  /** Returns handler results (promises included) so callers can await host acknowledgements. */
  emit<K extends keyof E>(name: K, payload: E[K]): unknown[] {
    const out: unknown[] = [];
    for (const fn of [...(this.handlers.get(name) ?? [])]) {
      try {
        out.push((fn as (p: E[K]) => unknown)(payload));
      } catch (e) {
        console.error(`[label-designer] ${String(name)} handler failed`, e);
      }
    }
    return out;
  }

  has(name: keyof E): boolean {
    return (this.handlers.get(name)?.size ?? 0) > 0;
  }
}
