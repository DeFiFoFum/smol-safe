import { describe, expect, it } from "vitest";

import { loginPath, safeNextPath } from "../src/lib/next";

describe("safeNextPath", () => {
  it.each([
    "/",
    "/safe/964/0x0000000000000000000000000000000000000001",
    "/safe/964/0x0000000000000000000000000000000000000001/new?targets=0x01|0x02&values=0|0",
    "/safe/945/0x0000000000000000000000000000000000000001/tx/0xabc#sig",
    "/path%20with%20space",
    "/safe?x=100%25",
    "/safe?q=%2525done",
  ])("keeps the same-origin path %s", (p) => {
    expect(safeNextPath(p)).toBe(p);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["number", 42],
    ["array", ["/safe"]],
    ["empty", ""],
    ["relative without slash", "safe/964"],
    ["protocol-relative", "//evil.example"],
    ["protocol-relative with path", "//evil.example/safe"],
    ["triple slash", "///evil.example"],
    ["slash backslash", "/\\evil.example"],
    ["backslash", "\\\\evil.example"],
    ["backslash inside", "/safe\\..\\x"],
    ["http scheme", "http://evil.example"],
    ["https scheme", "https://evil.example/safe"],
    ["javascript scheme", "javascript:alert(1)"],
    ["mixed-case scheme", "JaVaScRiPt:alert(1)"],
    ["data scheme", "data:text/html,<script>alert(1)</script>"],
    ["leading space", " /safe"],
    ["encoded double slash", "/%2F%2Fevil.example"],
    ["encoded double slash, lower case", "/%2f%2fevil.example"],
    ["fully encoded double slash", "%2F%2Fevil.example"],
    ["encoded backslash", "/%5Cevil.example"],
    ["encoded backslash, lower case", "/%5cevil.example"],
    ["double-encoded double slash", "/%252F%252Fevil.example"],
    ["double-encoded backslash", "/%255Cevil.example"],
    ["CR", "/safe\r\nLocation: http://evil.example"],
    ["LF", "/safe\nx"],
    ["encoded CRLF", "/safe%0D%0ALocation:%20http://evil.example"],
    ["tab", "/\t/evil.example"],
    ["NUL", "/safe\u0000"],
    ["bad percent encoding", "/%E0%A4%A"],
    ["too long", `/${"a".repeat(4096)}`],
    ["login loop", "/login?next=/safe"],
    ["api route", "/api/logout"],
    ["encoded login", "/%6cogin"],
    ["encoded api", "/%61pi/logout"],
    ["api with encoded slash", "/api%2Flogout"],
    ["double-encoded slash after a literal percent", "/%252F%252Fevil.example%25"],
    ["double-encoded backslash after a literal percent", "/a%25/%255Cevil.example"],
  ])("falls back to / for %s", (_name, p) => {
    expect(safeNextPath(p)).toBe("/");
  });

  it("every accepted value resolves to the app origin", () => {
    const base = "https://app.example";
    const inputs = ["/", "/safe/964/0x01", "/a?b=//c", "/a#//c", "/%2Fsafe"];
    for (const p of inputs) {
      const out = safeNextPath(p);
      expect(new URL(out, base).origin).toBe(base);
    }
  });
});

describe("loginPath", () => {
  it("adds next for a deep path and omits it for home", () => {
    expect(loginPath("/safe/964/0x01?x=1")).toBe(`/login?next=${encodeURIComponent("/safe/964/0x01?x=1")}`);
    expect(loginPath("/")).toBe("/login");
    expect(loginPath("//evil.example")).toBe("/login");
  });
});
