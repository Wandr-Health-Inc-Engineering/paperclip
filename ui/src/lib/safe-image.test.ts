import { describe, expect, it } from "vitest";
import { blockedImageLabel, isSafeImageSrc } from "./safe-image";

const origin = "http://127.0.0.1:3100";

describe("isSafeImageSrc (audit H1)", () => {
  it("loads tethr's own images and inline data", () => {
    expect(isSafeImageSrc("/api/attachments/x.png", origin)).toBe(true);
    expect(isSafeImageSrc("api/x.png", origin)).toBe(true);
    expect(isSafeImageSrc("http://127.0.0.1:3100/api/x.png", origin)).toBe(true);
    expect(isSafeImageSrc("data:image/png;base64,AAAA", origin)).toBe(true);
    expect(isSafeImageSrc(`blob:${origin}/abc`, origin)).toBe(true);
  });

  it("never loads another site's image", () => {
    expect(isSafeImageSrc("https://evil.example/p?d=secret", origin)).toBe(false);
    expect(isSafeImageSrc("//evil.example/p.png", origin)).toBe(false);
    expect(isSafeImageSrc("http://localhost:3100/x.png", origin)).toBe(false);
    expect(isSafeImageSrc("data:image/svg+xml;base64,AAAA", origin)).toBe(false);
    expect(isSafeImageSrc("javascript:alert(1)", origin)).toBe(false);
    expect(isSafeImageSrc("", origin)).toBe(false);
  });

  it("labels a blocked image by its alt text and host", () => {
    expect(blockedImageLabel("https://evil.example/p.png", "chart")).toBe("chart (evil.example)");
    expect(blockedImageLabel("https://evil.example/p.png", "")).toBe("evil.example");
  });
});
