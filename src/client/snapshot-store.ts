/**
 * Minimal writable snapshot store, vendored.
 *
 * The settings card needs exactly one thing from the host's client family:
 * a value holder with `getSnapshot` / `subscribe` / `set` so the slot
 * renderer's `useSyncExternalStore`-style hooks can read it.
 *
 * Earlier releases imported `createSnapshotStore` from
 * `@deepseek-ai/dsh-client-store`, but that package no longer ships with DSH
 * 0.4 (the same helper now lives inline inside each official client bundle and
 * is not re-exported). Keeping the ten lines here makes the plugin
 * self-contained across host versions instead of pinning a peer package that
 * may disappear.
 */

/** An observable value plus wholesale replacement. */
export interface SnapshotStore<T> {
  /** Current value; stable between writes, as React external stores require. */
  getSnapshot(): T
  /** Subscribe to writes; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void
  /** Replace the value and notify every listener. */
  set(next: T): void
}

/**
 * Create a snapshot store over an initial value.
 * @param initial - initial state.
 * @returns the writable store.
 */
export function createSnapshotStore<T>(initial: T): SnapshotStore<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set(next) {
      if (Object.is(next, value)) return
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}
