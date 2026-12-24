import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { FORGE_BRANDING, resolveBranding } from "../src/branding.config";

const pub = (p: string) => readFileSync(new URL(`../public${p}`, import.meta.url));

describe("Forge Safe favicon: the Forge icon inverted", () => {
  it("the forge preset uses the inverted favicon set", () => {
    expect(FORGE_BRANDING.favicon).toBe("/branding/forge/favicon.ico");
    expect(FORGE_BRANDING.icon).toBe("/branding/forge/favicon.svg");
    expect(FORGE_BRANDING.appleIcon).toBe("/branding/forge/apple-touch-icon.png");
    expect(resolveBranding({ BRANDING: "forge" }).appleIcon).toBe("/branding/forge/apple-touch-icon.png");
    expect(resolveBranding({}).appleIcon).toBeNull();
    expect(resolveBranding({ BRANDING: "forge", BRANDING_APPLE_ICON: "/branding/x/a.png" }).appleIcon).toBe("/branding/x/a.png");
    expect(() => resolveBranding({ BRANDING_APPLE_ICON: "https://cdn.example/a.png" })).toThrow(/branding/);
  });

  it("favicon.svg swaps the Forge colors: light tile, dark mark, no external reference", () => {
    const svg = pub("/branding/forge/favicon.svg").toString("utf8");
    const forge = pub("/branding/forge/forge-icon.svg").toString("utf8");
    expect(svg).toMatch(/<rect[^>]*fill="#FFFFFF"/i);
    expect(svg).not.toMatch(/fill="white"/i);
    expect(svg.match(/fill="#171411"/gi)?.length).toBe(5);
    // Same glyph paths as the Forge icon.
    const paths = (s: string) => [...s.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
    expect(paths(svg)).toEqual(paths(forge));
    expect(svg).not.toMatch(/href=|url\(|<image|<script/i);
  });

  it("favicon.ico holds 16, 32 and 48 px images", () => {
    const ico = pub("/branding/forge/favicon.ico");
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    const count = ico.readUInt16LE(4);
    const sizes = Array.from({ length: count }, (_, i) => ico[6 + i * 16] || 256);
    expect(sizes.sort((a, b) => a - b)).toEqual([16, 32, 48]);
  });

  it("apple-touch-icon.png is a 180x180 PNG", () => {
    const png = pub("/branding/forge/apple-touch-icon.png");
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(180);
    expect(png.readUInt32BE(20)).toBe(180);
  });
});
