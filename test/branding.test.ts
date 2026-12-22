import { describe, expect, it } from "vitest";

import { DEFAULT_BRANDING, FORGE_BRANDING, brandingCss, resolveBranding } from "../src/branding.config";

describe("branding", () => {
  it("no config keeps the built-in look: no brand CSS", () => {
    expect(resolveBranding({})).toEqual(DEFAULT_BRANDING);
    expect(brandingCss(resolveBranding({}))).toBe("");
  });

  it("BRANDING=forge selects the Forge preset", () => {
    const b = resolveBranding({ BRANDING: "forge" });
    expect(b).toEqual(FORGE_BRANDING);
    const css = brandingCss(b);
    expect(css).toContain("--bg: #F2F0EB;");
    expect(css).toContain("--surface: #FBFAF7;");
    expect(css).toContain("--accent: #161411;");
  });

  it("env overrides single fields", () => {
    const b = resolveBranding({ BRANDING: "forge", BRANDING_ENV_LABEL: "Forge 964 mainnet", BRANDING_ACCENT: "#123456", BRANDING_APP_NAME: "X" });
    expect(b.envLabel).toBe("Forge 964 mainnet");
    expect(b.colors.accent).toBe("#123456");
    expect(b.appName).toBe("X");
    expect(b.logo).toBe(FORGE_BRANDING.logo);
  });

  it("rejects bad values instead of injecting them", () => {
    expect(() => resolveBranding({ BRANDING_BACKGROUND: "red; } .box-red { display: none" })).toThrow(/color/);
    expect(() => resolveBranding({ BRANDING_LOGO: "https://cdn.example/logo.svg" })).toThrow(/branding/);
    expect(() => resolveBranding({ BRANDING_LOGO: "/../secret" })).toThrow(/branding/);
    expect(() => resolveBranding({ BRANDING: "nope" })).toThrow(/preset/);
    for (const bad of [
      "//example.com/logo.svg",
      "/branding//example.com/logo.svg",
      "https://example.com/branding/logo.svg",
      "/branding/logo.svg?x=1",
      "/branding/logo.html",
      "/api/proposals",
      "/branding/../secret.svg",
      "/branding/.hidden.svg",
      "\\\\example.com\\logo.svg",
    ])
      expect(() => resolveBranding({ BRANDING_LOGO: bad })).toThrow(/branding/);
    expect(resolveBranding({ BRANDING_LOGO: "/branding/acme/logo.png" }).logo).toBe("/branding/acme/logo.png");
  });

  it("brand CSS never sets the status colors", () => {
    const css = brandingCss(resolveBranding({ BRANDING: "forge" }));
    expect(css).not.toMatch(/--(red|redbg|amber|amberbg|green|greenbg)\b/);
    expect(css).not.toMatch(/display|visibility|opacity/);
  });
});

describe("protected colors", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  const theme = readFileSync(new URL("../src/app/theme.css", import.meta.url), "utf8");

  it("secure panels and warnings use only scheme-fixed variables", () => {
    const rules = css.split("\n").filter((l) => /^(\.secure|\.error|\.box-red|\.box-amber|\.box-green)/.test(l));
    expect(rules.length).toBeGreaterThanOrEqual(7);
    for (const r of rules) for (const v of r.match(/var\(--[a-z-]+\)/g) ?? []) expect(v).toMatch(/var\(--(secure-[a-z]+|red|redbg|amber|amberbg|green|greenbg)\)/);
  });

  it("branding never sets a secure or status variable", () => {
    const hostile = resolveBranding({ BRANDING: "forge", BRANDING_TEXT: "#fff", BRANDING_SURFACE: "#fff", BRANDING_MUTED: "#fff", BRANDING_BACKGROUND: "#fff" });
    expect(brandingCss(hostile)).not.toMatch(/--secure|--red|--amber|--green/);
    expect(theme).toMatch(/--secure-fg: #111; --secure-bg: #fff;/);
  });
});
