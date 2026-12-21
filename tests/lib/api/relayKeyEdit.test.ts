import { describe, expect, it } from "vitest";
import {
  MAX_ALLOWED_MODELS,
  MAX_ALLOWED_MODEL_BYTES,
  validateAllowedModels,
} from "@/lib/api/relayKeyEdit";

describe("validateAllowedModels", () => {
  it("rejects internal whitespace and ASCII/C1 control characters matching Rust and Go rules", () => {
    for (const invalid of [
      "claude sonnet *",
      "gpt\t6.2-sol",
      "gpt-6.2\nsol",
      "gpt-6.2\rsol",
      "gpt-6.2\u00a0sol",
      "gpt-6.2\u3000sol",
      "gpt-6.2\u0000sol",
      "gpt-6.2\u001fsol",
      "gpt-6.2\u007fsol",
      "gpt-6.2\u0085sol",
      "gpt-6.2\u009fsol",
    ]) {
      expect(
        validateAllowedModels([invalid]),
        `reject ${JSON.stringify(invalid)}`,
      ).toEqual({
        kind: "invalidChars",
        model: invalid.trim(),
      });
    }
  });

  it("trims outer whitespace and accepts valid exact and wildcard model entries", () => {
    expect(
      validateAllowedModels([
        "  claude-sonnet-*  ",
        "gpt-6.2-sol",
        "models/gemini-3.8-flash",
      ]),
    ).toBeNull();
  });

  it("enforces MAX_ALLOWED_MODELS and MAX_ALLOWED_MODEL_BYTES", () => {
    const tooMany = Array.from(
      { length: MAX_ALLOWED_MODELS + 1 },
      (_, i) => `model-${i}`,
    );
    expect(validateAllowedModels(tooMany)).toEqual({ kind: "tooMany" });

    const tooLong = "a".repeat(MAX_ALLOWED_MODEL_BYTES + 1);
    expect(validateAllowedModels([tooLong])).toEqual({
      kind: "tooLong",
      model: tooLong,
    });
  });
});
