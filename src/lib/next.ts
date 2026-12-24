/** Longest next path kept; a longer one falls back to "/". */
const MAX_NEXT_LENGTH = 2_048;

/** Control characters (CR, LF, tab, NUL and others) and the backslash, which browsers read as "/". */
const UNSAFE_CHARS = /[\u0000-\u001f\u007f\\]/;

/** Decodes up to 5 layers of percent encoding. Returns null on bad encoding or more layers. */
function fullyDecoded(s: string): string | null {
  let cur = s;
  for (let i = 0; i < 5; i++) {
    let next: string;
    try {
      next = decodeURIComponent(cur);
    } catch {
      return null;
    }
    if (next === cur) return cur;
    cur = next;
  }
  return null;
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
  const url = new URL(raw, "http://next.invalid");
  if (url.origin !== "http://next.invalid") return "/";
  if (url.pathname === "/login" || url.pathname.startsWith("/login/") || url.pathname.startsWith("/api/")) return "/";
  return raw;
}

/** The login page URL that returns to `path` after login. */
export function loginPath(path: string): string {
  const next = safeNextPath(path);
  return next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
}
