import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { pelicanApi } from "./relayPelican";

beforeEach(() => invoke.mockReset());

/** 网关 GET /pelican-showcase 的真实形状（334db3191 PelicanShowcaseView） */
const PELICAN_VIEW = {
  enabled: true,
  api_enabled: true,
  max_items: 20,
  retention_days: 7,
  groups: [
    {
      id: 3,
      name: "示例分组",
      platform: "openai",
      items: [
        {
          id: 7,
          group_id: 3,
          model_id: "gpt-5.2",
          reasoning_effort: "high",
          latency_ms: 1200,
          generated_at: "2026-11-30T12:00:00Z",
        },
      ],
    },
    { id: 4, name: "空分组", platform: "anthropic", items: [] },
  ],
};

describe("pelicanApi.list", () => {
  it("reads the gateway's grouped showcase shape", async () => {
    invoke.mockResolvedValueOnce(PELICAN_VIEW);
    const data = await pelicanApi.list();
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "pelican.list",
      args: null,
    });
    expect(data).toEqual({
      enabled: true,
      apiEnabled: true,
      maxItems: 20,
      retentionDays: 7,
      groups: [
        {
          id: 3,
          name: "示例分组",
          platform: "openai",
          items: [
            {
              id: 7,
              groupId: 3,
              model: "gpt-5.2",
              reasoningEffort: "high",
              latencyMs: 1200,
              generatedAt: "2026-11-30T12:00:00Z",
            },
          ],
        },
        { id: 4, name: "空分组", platform: "anthropic", items: [] },
      ],
    });
  });

  it("reads a closed gallery (enabled=false, groups null)", async () => {
    invoke.mockResolvedValueOnce({
      enabled: false,
      max_items: 0,
      retention_days: 0,
      groups: null,
    });
    const data = await pelicanApi.list();
    expect(data.enabled).toBe(false);
    expect(data.apiEnabled).toBe(false);
    expect(data.groups).toEqual([]);
  });
});

describe("pelicanApi.item", () => {
  const ITEM = {
    id: 42,
    group_id: 3,
    model_id: "gpt-5.2",
    reasoning_effort: "high",
    latency_ms: 12300,
    generated_at: "2026-11-30T12:00:00Z",
    response_text: "<svg viewBox='0 0 10 10'></svg>",
  };

  it("calls pelican.item with the id in the path", async () => {
    invoke.mockResolvedValueOnce(ITEM);
    const item = await pelicanApi.item(42);
    expect(invoke).toHaveBeenLastCalledWith("relay_call", {
      endpoint: "pelican.item",
      args: { path: { id: "42" } },
    });
    expect(item).toEqual({
      id: 42,
      groupId: 3,
      model: "gpt-5.2",
      reasoningEffort: "high",
      latencyMs: 12300,
      generatedAt: "2026-11-30T12:00:00Z",
      responseText: "<svg viewBox='0 0 10 10'></svg>",
    });
  });

  it("reads a missing response_text as an empty string", async () => {
    const { response_text: _omitted, ...withoutText } = ITEM;
    invoke.mockResolvedValueOnce({
      ...withoutText,
      reasoning_effort: null,
      latency_ms: null,
    });
    const item = await pelicanApi.item(42);
    expect(item.responseText).toBe("");
    expect(item.reasoningEffort).toBeNull();
    expect(item.latencyMs).toBeNull();
  });

  it("rejects a malformed answer as unexpectedResponse", async () => {
    invoke.mockResolvedValueOnce({ ...ITEM, response_text: 123 });
    await expect(pelicanApi.item(42)).rejects.toMatchObject({
      kind: "unexpectedResponse",
    });
  });

  it("refuses ids that are not positive integers without calling the backend", async () => {
    for (const id of [0, -1, 1.5, Number.NaN]) {
      await expect(pelicanApi.item(id)).rejects.toMatchObject({
        kind: "invalidRequest",
      });
    }
    expect(invoke).not.toHaveBeenCalled();
  });
});
