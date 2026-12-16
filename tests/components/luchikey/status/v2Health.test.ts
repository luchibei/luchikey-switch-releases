import { describe, expect, it } from "vitest";
import { scoreState } from "@/components/luchikey/status/v2Health";

describe("scoreState", () => {
  it("maps 0-100 scores onto the three bands", () => {
    expect(scoreState(80, "unknown", true, "overall")).toBe("ok");
    expect(scoreState(79.9, "ok", true, "overall")).toBe("degraded");
    expect(scoreState(50, "ok", true, "overall")).toBe("degraded");
    expect(scoreState(49.9, "ok", true, "overall")).toBe("down");
  });

  it("treats a missing first-token score as unknown, never as a failure", () => {
    expect(scoreState(null, "down", true, "ttft")).toBe("unknown");
  });

  it("falls back to the coarse state when other scores are missing", () => {
    expect(scoreState(null, "degraded", true, "overall")).toBe("degraded");
    expect(scoreState(undefined, "down", true, "cache")).toBe("down");
  });

  it("is unknown without samples whatever the score says", () => {
    expect(scoreState(95, "ok", false, "overall")).toBe("unknown");
  });
});
