/** Longest next path kept; a longer one falls back to "/". */
const MAX_NEXT_LENGTH = 2_048;

/** Control characters (CR, LF, tab, NUL and others) and the backslash, which browsers read as "/". */
const UNSAFE_CHARS = /[\u0000-\u001f\u007f\\]/;

/** Decodes each run of valid escapes and keeps a lone "%" (a literal percent from "%25") as is. */
function decodeEscapes(s: string): string {
  return s.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/**
 * Decodes up to 5 layers of percent encoding. The raw value must be valid encoding; later layers
 * may hold a literal "%". Returns null on bad raw encoding or more layers.
 */
function fullyDecoded(s: string): string | null {
  let cur: string;
  try {
    cur = decodeURIComponent(s);
  } catch {
    return null;
  }
  for (let i = 0; i < 5; i++) {
    const next = decodeEscapes(cur);
    if (next === cur) return cur;
    cur = next;
  }
  return null;
}

const BASE = "http://next.invalid";

/** Login and API paths are not destinations: login would return to itself, an API gives JSON. */
function isExcluded(path: string): boolean {
  const p = new URL(path, BASE).pathname;
  return p === "/login" || p.startsWith("/login/") || p.startsWith("/api/");
}

/** A path is safe if it starts with exactly one "/" and has no control char or backslash. */
function isSafePath(s: string): boolean {
  return s.startsWith("/") && !s.startsWith("//") && !UNSAFE_CHARS.test(s);
}

/**
 * The post-login destination: `raw` if it is a same-origin relative path, else "/".
 * Both the raw and the fully decoded form must pass, so encoded "//" or "\" cannot slip through.
 * Login and API paths also give "/", so login never returns to itself or to a JSON route.
 */
export function safeNextPath(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_NEXT_LENGTH) return "/";
  const decoded = fullyDecoded(raw);
  if (decoded === null || !isSafePath(raw) || !isSafePath(decoded)) return "/";
  if (new URL(raw, BASE).origin !== BASE) return "/";
  // The decoded form too: Next.js matches /%6cogin or /api%2Flogout to the decoded route.
  if (isExcluded(raw) || isExcluded(decoded)) return "/";
  return raw;
}

/** The login page URL that returns to `path` after login. */
export function loginPath(path: string): string {
  const next = safeNextPath(path);
  return next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
}
