export class Emitter<M extends object> {
  private readonly map = new Map<keyof M, Set<(v: never) => void>>();
  on<K extends keyof M>(k: K, fn: (v: M[K]) => void): () => void {
    let set = this.map.get(k);
    if (!set) this.map.set(k, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }
  emit<K extends keyof M>(k: K, v: M[K]): void {
    for (const fn of [...(this.map.get(k) ?? [])]) fn(v as never);
  }
}
