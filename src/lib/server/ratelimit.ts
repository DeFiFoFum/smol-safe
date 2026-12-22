/**
 * Login rate limit, in process memory: at most PER_KEY failed attempts per client key and
 * GLOBAL failed attempts in total per window. The global cap holds even if a client spoofs
 * X-Forwarded-For. A restart clears it; one instance is assumed.
 */
const WINDOW_MS = 15 * 60 * 1000;
const PER_KEY = 5;
const GLOBAL = 50;

const failures = new Map<string, number[]>();
let globalFailures: number[] = [];

function recent(list: number[], now: number): number[] {
  return list.filter((t) => now - t < WINDOW_MS);
}

export function loginAllowed(key: string, now = Date.now()): boolean {
  globalFailures = recent(globalFailures, now);
  const mine = recent(failures.get(key) ?? [], now);
  failures.set(key, mine);
  return mine.length < PER_KEY && globalFailures.length < GLOBAL;
}

export function recordLoginFailure(key: string, now = Date.now()): void {
  failures.set(key, [...recent(failures.get(key) ?? [], now), now]);
  globalFailures.push(now);
}

export function recordLoginSuccess(key: string): void {
  failures.delete(key);
}
