/**
 * Cache en memoria RAM con deduplicación en vuelo (singleflight) y respaldo stale-on-error.
 * Protege Supabase frente a estampidas cuando expira el TTL bajo alta concurrencia.
 */
export class TtlCache {
  private store = new Map<string, { data: any; timestamp: number }>();
  private inflight = new Map<string, Promise<any>>();
  private globalVersion = 0;
  private keyVersions = new Map<string, number>();

  constructor(private readonly defaultTtlMs = 60 * 1000) {}

  private getVersionToken(key: string): string {
    return `${this.globalVersion}:${this.keyVersions.get(key) ?? 0}`;
  }

  async getOrSet<T>(key: string, fetcher: () => Promise<T>, ttlMs = this.defaultTtlMs): Promise<T> {
    const now = Date.now();
    const cached = this.store.get(key);
    if (cached && now - cached.timestamp < ttlMs) {
      return cached.data as T;
    }

    const pending = this.inflight.get(key);
    if (pending) {
      return pending as Promise<T>;
    }

    const versionAtStart = this.getVersionToken(key);
    const promise = (async () => {
      try {
        const fresh = await fetcher();
        if (this.getVersionToken(key) === versionAtStart) {
          this.store.set(key, { data: fresh, timestamp: Date.now() });
        }
        return fresh;
      } catch (err) {
        if (cached && this.getVersionToken(key) === versionAtStart) {
          return cached.data as T;
        }
        throw err;
      } finally {
        if (this.inflight.get(key) === promise) {
          this.inflight.delete(key);
        }
      }
    })();

    this.inflight.set(key, promise);
    return promise;
  }

  invalidate(keyPrefix?: string) {
    if (!keyPrefix) {
      this.globalVersion += 1;
      this.keyVersions.clear();
      this.store.clear();
      this.inflight.clear();
      return;
    }
    for (const k of new Set([...this.store.keys(), ...this.inflight.keys()])) {
      if (k.startsWith(keyPrefix)) {
        this.keyVersions.set(k, (this.keyVersions.get(k) ?? 0) + 1);
        this.store.delete(k);
        this.inflight.delete(k);
      }
    }
  }
}
