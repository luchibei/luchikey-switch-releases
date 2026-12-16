import { describe, expect, it } from "vitest";
import { validateCustomKey } from "@/components/luchikey/keys/customKeyRule";

describe("validateCustomKey", () => {
  it("accepts 16-128 letters, digits, _ and -", () => {
    expect(validateCustomKey("sk_test-1234_ABCD")).toBeNull();
    expect(validateCustomKey("a".repeat(16))).toBeNull();
    expect(validateCustomKey("a".repeat(128))).toBeNull();
  });

  it("refuses short, long and other characters without trimming", () => {
    expect(validateCustomKey("")).toBe("empty");
    expect(validateCustomKey("a".repeat(15))).toBe("tooShort");
    expect(validateCustomKey("a".repeat(129))).toBe("tooLong");
    expect(validateCustomKey(" sk_test-123456789 ")).toBe("invalidChars");
    expect(validateCustomKey("sk-test-123456789!")).toBe("invalidChars");
  });
});
