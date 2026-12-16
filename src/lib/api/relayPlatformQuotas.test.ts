import { beforeEach, describe, expect, it, vi } from "vitest";
import { platformQuotasApi } from "./relayPlatformQuotas";

const relayCallMock = vi.hoisted(() => vi.fn());

vi.mock("./relayGateway", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./relayGateway")>();
  return {
    ...actual,
    relayCall: (action: string, schema: { parse: (v: unknown) => unknown }) =>
      relayCallMock(action, schema),
  };
});

describe("relayPlatformQuotas", () => {
  beforeEach(() => {
    relayCallMock.mockReset();
  });

  it("parses null/missing limits as null, 0 as 0, string '10' as 10, and missing usage as 0", async () => {
    relayCallMock.mockImplementation(
      async (_action: string, schema: { parse: (v: unknown) => unknown }) =>
        schema.parse({
          platform_quotas: [
            {
              platform: "anthropic",
              daily_limit_usd: null,
              weekly_limit_usd: 0,
              monthly_limit_usd: "10",
            },
          ],
        }),
    );

    const list = await platformQuotasApi.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      platform: "anthropic",
      dailyUsageUsd: 0,
      dailyLimitUsd: null,
      weeklyUsageUsd: 0,
      weeklyLimitUsd: 0,
      monthlyUsageUsd: 0,
      monthlyLimitUsd: 10,
    });
  });
});
