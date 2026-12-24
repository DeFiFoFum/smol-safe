/**
 * Branding: name, images and colors. Pick a preset with the BRANDING env var and override single
 * fields with BRANDING_* env vars. The server reads them on each request, so a change needs a
 * restart, not a rebuild. Status colors (red, amber, green) are not configurable, so branding
 * cannot hide or restyle a security warning.
 */
export interface Branding {
  appName: string;
  /** Header logo, a path under public/ (SVG or PNG). */
  logo: string | null;
  /** Favicon, a path under public/ (ICO, PNG or SVG). */
  favicon: string | null;
  /** Optional SVG icon for browsers that use it in place of the favicon. */
  icon: string | null;
  /** Home screen icon for iOS, a 180x180 PNG under public/. */
  appleIcon: string | null;
  /** Small label in the header, for example "Forge 964 mainnet". */
  envLabel: string | null;
  /** Color scheme. "auto" follows the OS light or dark setting. */
  scheme: "auto" | "light" | "dark";
  /** CSS colors. null keeps the built-in value of the scheme. */
  colors: {
    background: string | null;
    surface: string | null;
    accent: string | null;
    /** Text on the accent color (button labels). */
    accentText: string | null;
    text: string | null;
    muted: string | null;
    border: string | null;
  };
}

/** The look of the app with no configuration. */
export const DEFAULT_BRANDING: Branding = {
  appName: "smol-safe",
  logo: null,
  favicon: null,
  icon: null,
  appleIcon: null,
  envLabel: null,
  scheme: "auto",
  colors: { background: null, surface: null, accent: null, accentText: null, text: null, muted: null, border: null },
};

/**
 * Forge light theme, from the public Forge web app theme tokens. The favicon set is the Forge icon
 * with its colors swapped (dark mark on a light tile), so it reads as Forge but as another app.
 */
export const FORGE_BRANDING: Branding = {
  appName: "Forge Safe",
  logo: "/branding/forge/logo.svg",
  favicon: "/branding/forge/favicon.ico",
  icon: "/branding/forge/favicon.svg",
  appleIcon: "/branding/forge/apple-touch-icon.png",
  envLabel: null,
  scheme: "light",
  colors: {
    background: "#F2F0EB",
    surface: "#FBFAF7",
    accent: "#161411",
    accentText: "#FFFFFF",
    text: "#161411",
    muted: "#646059",
    border: "#DCD9D2",
  },
};

export const PRESETS: Record<string, Branding> = { default: DEFAULT_BRANDING, forge: FORGE_BRANDING };

const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*[0-9.%\s,/]+\))$/;
/** One leading slash, under /branding/, plain path segments, an image extension. */
const ASSET = /^\/branding(\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+\.(svg|png|ico|webp)$/;

function color(v: string | undefined, fallback: string | null): string | null {
  if (v === undefined || v === "") return fallback;
  if (!COLOR.test(v.trim())) throw new Error(`invalid branding color "${v}"`);
  return v.trim();
}

function asset(v: string | undefined, fallback: string | null): string | null {
  if (v === undefined || v === "") return fallback;
  if (!ASSET.test(v) || v.includes("..") || v.includes("//")) throw new Error(`branding asset "${v}" must be a .svg, .png, .ico or .webp path under /branding/`);
  return v;
}

function text(v: string | undefined, fallback: string | null, max: number): string | null {
  if (v === undefined || v === "") return fallback;
  return v.slice(0, max);
}

/** The branding for an env (process.env by default). An invalid value throws, so a typo is seen at once. */
export function resolveBranding(env: Record<string, string | undefined> = process.env): Branding {
  const name = (env.BRANDING || "default").toLowerCase();
  const base = PRESETS[name];
  if (!base) throw new Error(`unknown BRANDING preset "${name}"; use one of ${Object.keys(PRESETS).join(", ")}`);
  const scheme = env.BRANDING_SCHEME || base.scheme;
  if (scheme !== "auto" && scheme !== "light" && scheme !== "dark") throw new Error(`invalid BRANDING_SCHEME "${scheme}"`);
  return {
    appName: text(env.BRANDING_APP_NAME, base.appName, 40)!,
    logo: asset(env.BRANDING_LOGO, base.logo),
    favicon: asset(env.BRANDING_FAVICON, base.favicon),
    icon: asset(env.BRANDING_ICON, base.icon),
    appleIcon: asset(env.BRANDING_APPLE_ICON, base.appleIcon),
    envLabel: text(env.BRANDING_ENV_LABEL, base.envLabel, 40),
    scheme,
    colors: {
      background: color(env.BRANDING_BACKGROUND, base.colors.background),
      surface: color(env.BRANDING_SURFACE, base.colors.surface),
      accent: color(env.BRANDING_ACCENT, base.colors.accent),
      accentText: color(env.BRANDING_ACCENT_TEXT, base.colors.accentText),
      text: color(env.BRANDING_TEXT, base.colors.text),
      muted: color(env.BRANDING_MUTED, base.colors.muted),
      border: color(env.BRANDING_BORDER, base.colors.border),
    },
  };
}

/**
 * The CSS that applies a branding: brand variables only. The status variables (--red, --amber,
 * --green and their backgrounds) follow the scheme and are never taken from the config.
 */
export function brandingCss(b: Branding): string {
  const vars: [string, string | null][] = [
    ["--bg", b.colors.background],
    ["--surface", b.colors.surface],
    ["--accent", b.colors.accent],
    ["--accent-fg", b.colors.accentText],
    ["--fg", b.colors.text],
    ["--muted", b.colors.muted],
    ["--line", b.colors.border],
  ];
  const set = vars.filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v};`);
  if (b.scheme === "auto" && set.length === 0) return "";
  return `html[data-scheme][data-brand] { ${set.join(" ")} }`;
}
