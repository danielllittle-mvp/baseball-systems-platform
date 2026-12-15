import { LRUCache } from 'lru-cache';

export interface Cache {
  wrap<T>(key: string, fn: () => Promise<T>): Promise<T>;
  clear(): void;
}

// Read-through cache for slow-changing GOLD queries (GOLD is republished once a
// day).  In-flight requests for the same key share one warehouse query.
export function createCache({ ttlMs, max = 500 }: { ttlMs: number; max?: number }): Cache {
  const lru = new LRUCache<string, Promise<unknown>>({ max, ttl: Math.max(ttlMs, 1) });
  return {
    wrap<T>(key: string, fn: () => Promise<T>): Promise<T> {
      if (ttlMs <= 0) return fn();
      const hit = lru.get(key);
      if (hit) return hit as Promise<T>;
      const pending = fn().catch((err: unknown) => {
        lru.delete(key); // never cache failures
        throw err;
      });
      lru.set(key, pending);
      return pending;
    },
    clear: () => lru.clear(),
  };
}
