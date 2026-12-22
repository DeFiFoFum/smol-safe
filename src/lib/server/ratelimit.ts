/**
 * Fixed-window attempt limiter in process memory. `reserve` counts an attempt synchronously,
 * before the caller awaits anything, so concurrent requests cannot pass the limit together.
 * Keys are client addresses from a trusted proxy header (see clientKey). There is no global
 * cap, so failures from one client never lock out another. The key map is bounded: expired
 * entries are removed, and if the map is still full a new key is refused (fail closed). An
 * unexpired throttle is never evicted. A restart clears it; one instance is assumed.
 */
export interface Limiter {
  /** Counts one attempt for `key`. False if the key already used its attempts in the window. */
  reserve(key: string, now?: number): boolean;
  /** Clears the attempts of `key` (after a successful login). */
  reset(key: string): void;
  size(): number;
}

export function createLimiter(opts: { max: number; windowMs: number; maxKeys: number }): Limiter {
  const hits = new Map<string, number[]>();
  const prune = (now: number) => {
    for (const [k, list] of hits) {
      const fresh = list.filter((t) => now - t < opts.windowMs);
      if (fresh.length === 0) hits.delete(k);
      else hits.set(k, fresh);
    }
  };
  return {
    reserve(key, now = Date.now()) {
      let list = (hits.get(key) ?? []).filter((t) => now - t < opts.windowMs);
      if (list.length >= opts.max) {
        hits.set(key, list);
        return false;
      }
      if (!hits.has(key) && hits.size >= opts.maxKeys) {
        prune(now);
        if (hits.size >= opts.maxKeys) return false;
      }
      list = [...list, now];
      hits.delete(key);
      hits.set(key, list);
      return true;
    },
    reset(key) {
      hits.delete(key);
    },
    size() {
      return hits.size;
    },
  };
}

/** Login: 5 attempts per client per 15 minutes. */
export const loginLimiter = createLimiter({ max: 5, windowMs: 15 * 60 * 1000, maxKeys: 10_000 });
/** Proposal creation: 20 per client per hour. */
export const proposalLimiter = createLimiter({ max: 20, windowMs: 60 * 60 * 1000, maxKeys: 10_000 });

/** API reads (list and detail) per client: each read can cost several RPC calls. */
export const readLimiter = createLimiter({ max: 120, windowMs: 60 * 1000, maxKeys: 10_000 });

/**
 * The client key. TRUSTED_IP_HEADER names a header that the reverse proxy in front of the app
 * sets and that clients cannot set (for example x-real-ip, or cf-connecting-ip behind
 * Cloudflare). For x-forwarded-for the right-most entry is used, the one the proxy appended.
 * Without the setting all clients share one key.
 */
export function clientKey(headers: Headers): string {
  const name = process.env.TRUSTED_IP_HEADER?.toLowerCase();
  if (!name) return "shared";
  const v = headers.get(name);
  if (!v) return "no-ip";
  const parts = v.split(",").map((s) => s.trim()).filter(Boolean);
  const ip = name === "x-forwarded-for" ? parts[parts.length - 1] : parts[0];
  return (ip ?? "no-ip").slice(0, 64);
}
