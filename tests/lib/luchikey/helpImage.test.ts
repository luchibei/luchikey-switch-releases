import { describe, expect, it } from "vitest";
import { parseHelpImage } from "@/lib/luchikey/helpImage";

describe("parseHelpImage", () => {
  it("accepts png data URLs as inline", () => {
    const src = "data:image/png;base64,iVBORw0KGgo=";
    expect(parseHelpImage(src)).toEqual({ kind: "inline", src });
  });

  it("rejects svg data URLs", () => {
    expect(parseHelpImage("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
  });

  it("rejects oversized data URLs", () => {
    const huge = `data:image/png;base64,${"A".repeat(600_000)}`;
    expect(parseHelpImage(huge)).toBeNull();
  });

  it("treats luchikey.com and luchikey.cn https URLs as inline and third-party https as external", () => {
    expect(parseHelpImage("https://static.luchikey.com/x.png")).toEqual({
      kind: "inline",
      src: "https://static.luchikey.com/x.png",
    });
    expect(parseHelpImage("https://static.luchikey.cn/x.png")).toEqual({
      kind: "inline",
      src: "https://static.luchikey.cn/x.png",
    });
    expect(parseHelpImage("https://evil.example/x.png")).toEqual({
      kind: "external",
      url: "https://evil.example/x.png",
    });
  });

  it("rejects http and javascript URLs", () => {
    expect(parseHelpImage("http://static.luchikey.com/x.png")).toBeNull();
    expect(parseHelpImage("javascript:alert(1)")).toBeNull();
  });
});
