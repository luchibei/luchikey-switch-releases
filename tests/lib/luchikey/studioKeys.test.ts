import { describe, expect, it } from "vitest";
import {
  isStudioManagedKey,
  splitStudioManagedKeys,
} from "@/lib/luchikey/studioKeys";

describe("studioKeys classification", () => {
  it("detects studio-managed key names and prefixes", () => {
    for (const name of [
      "luchikey-default-image",
      "xinghui-default-image",
      "xinghui-custom-123",
      "luchikey-system-chat",
      "生图",
    ]) {
      expect(isStudioManagedKey({ name })).toBe(true);
    }
    for (const name of ["Claude 工作", "Codex CLI", "my-key"]) {
      expect(isStudioManagedKey({ name })).toBe(false);
    }
  });

  it("splits regular and managed keys cleanly", () => {
    const res = splitStudioManagedKeys([
      { id: 1, name: "Claude" },
      { id: 2, name: "luchikey-default-image" },
      { id: 3, name: "生图" },
    ]);
    expect(res.regular.map((k) => k.id)).toEqual([1]);
    expect(res.managed.map((k) => k.id)).toEqual([2, 3]);
  });
});
