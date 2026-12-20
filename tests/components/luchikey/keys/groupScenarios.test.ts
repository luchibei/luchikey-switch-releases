import { describe, expect, it } from "vitest";
import type { RelayGroup } from "@/lib/api/relayAccount";
import { pickGroupForScenario } from "@/components/luchikey/keys/groupScenarios";

function group(overrides: Partial<RelayGroup>): RelayGroup {
  return {
    id: 1,
    name: "Group",
    description: "",
    platform: "openai",
    rateMultiplier: 1,
    subscriptionType: "standard",
    claudeCodeOnly: false,
    allowMessagesDispatch: false,
    peakRateEnabled: false,
    allowImageGeneration: false,
    ...overrides,
  };
}

describe("pickGroupForScenario", () => {
  it("picks the cheapest OpenAI group without image or Claude-only for Codex", () => {
    const groups = [
      group({
        id: 1,
        name: "OpenAI Image",
        allowImageGeneration: true,
        rateMultiplier: 0.5,
      }),
      group({ id: 2, name: "OpenAI Expensive", rateMultiplier: 2 }),
      group({ id: 3, name: "OpenAI Cheap", rateMultiplier: 0.8 }),
      group({
        id: 4,
        name: "OpenAI ClaudeOnly",
        claudeCodeOnly: true,
        rateMultiplier: 0.2,
      }),
    ];
    expect(pickGroupForScenario(groups, "codex")).toEqual({
      group: groups[2],
      count: 2,
    });
  });

  it("falls back to any OpenAI group when all non-ClaudeOnly OpenAI groups allow image", () => {
    const groups = [
      group({
        id: 1,
        name: "OpenAI Image",
        allowImageGeneration: true,
        rateMultiplier: 1.5,
      }),
      group({
        id: 2,
        name: "Anthropic",
        platform: "anthropic",
        rateMultiplier: 0.5,
      }),
    ];
    expect(pickGroupForScenario(groups, "codex")).toEqual({
      group: groups[0],
      count: 1,
    });
  });

  it("prefers Anthropic for Claude Code, then dispatch-enabled groups", () => {
    const dispatchOpenai = group({
      id: 1,
      name: "OpenAI Dispatch",
      platform: "openai",
      allowMessagesDispatch: true,
      rateMultiplier: 0.5,
    });
    const anthropic = group({
      id: 2,
      name: "Claude",
      platform: "anthropic",
      rateMultiplier: 1,
    });
    expect(
      pickGroupForScenario([dispatchOpenai, anthropic], "claudeCode"),
    ).toEqual({
      group: anthropic,
      count: 1,
    });
    expect(pickGroupForScenario([dispatchOpenai], "claudeCode")).toEqual({
      group: dispatchOpenai,
      count: 1,
    });
  });

  it("returns nothing for image when no group allows it", () => {
    const groups = [
      group({ id: 1, name: "OpenAI" }),
      group({ id: 2, name: "Claude", platform: "anthropic" }),
    ];
    expect(pickGroupForScenario(groups, "image")).toEqual({
      group: null,
      count: 0,
    });
  });

  it("uses the personal rate when there is one", () => {
    const a = group({ id: 1, name: "A", rateMultiplier: 1 });
    const b = group({ id: 2, name: "B", rateMultiplier: 1.5 });
    expect(pickGroupForScenario([a, b], "codex", { 2: 0.4 })).toEqual({
      group: b,
      count: 2,
    });
  });

  it("excludes typesafe groups from ide scenario in both primary and fallback pools", () => {
    const typesafe = group({
      id: 1,
      name: "SystemOne",
      platform: "typesafe",
      rateMultiplier: 0.1,
    });
    const anthropic = group({
      id: 2,
      name: "Claude",
      platform: "anthropic",
      rateMultiplier: 1,
    });
    expect(pickGroupForScenario([typesafe, anthropic], "ide")).toEqual({
      group: anthropic,
      count: 1,
    });
    expect(pickGroupForScenario([typesafe], "ide")).toEqual({
      group: null,
      count: 0,
    });
  });
});
