import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import type { PricingGroup, PricingModel } from "@/lib/api/relayPricing";
import { PriceModelRow } from "@/components/luchikey/prices/PriceModelRow";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

const makeGroup = (overrides: Partial<PricingGroup> = {}): PricingGroup => ({
  id: 1,
  name: "Test Group",
  description: "",
  platform: "openai",
  subscriptionType: "standard",
  rateMultiplier: 1,
  userRateMultiplier: null,
  peakRateEnabled: false,
  peakStart: "",
  peakEnd: "",
  peakRateMultiplier: 1,
  isExclusive: false,
  imageRateIndependent: false,
  imageRateMultiplier: 1,
  videoRateIndependent: false,
  videoRateMultiplier: 1,
  longContextPricingEnabled: true,
  allowImageGeneration: false,
  models: [],
  ...overrides,
});

const makeModel = (overrides: Partial<PricingModel> = {}): PricingModel => ({
  name: "gpt-5",
  platform: "openai",
  pricing: {
    billingMode: "token",
    inputPrice: 0.000003,
    outputPrice: 0.000015,
    cacheWritePrice: null,
    cacheWrite1hPrice: null,
    cacheWrite12hPrice: null,
    cacheReadPrice: null,
    imageInputPrice: null,
    imageOutputPrice: null,
    imageMinimumCharge: null,
    perRequestPrice: null,
    reasoningEffortMultipliers: {},
    maxReasoningEffortMultiplier: null,
    intervals: [],
  },
  officialPricing: null,
  longContextBasis: null,
  timePricing: null,
  ...overrides,
});

const iv = (
  overrides: Partial<NonNullable<PricingModel["pricing"]>["intervals"][number]>,
) => ({
  minTokens: 0,
  maxTokens: null,
  tierLabel: "",
  inputPrice: null,
  outputPrice: null,
  cacheWritePrice: null,
  cacheWrite1hPrice: null,
  cacheWrite12hPrice: null,
  cacheReadPrice: null,
  inputMultiplier: null,
  outputMultiplier: null,
  cacheWriteMultiplier: null,
  cacheReadMultiplier: null,
  perRequestPrice: null,
  ...overrides,
});

const CNY_META = {
  walletCurrency: "CNY",
  walletUnitValue: 1,
  customerCurrency: "CNY",
  officialCurrency: "USD",
  officialPlatformCurrencies: {},
  officialModelCurrencies: {},
};

describe("PriceModelRow", () => {
  it("shows 1K/2K/4K per-image prices at the independent image rate without context-tier collapse", () => {
    const group = makeGroup({
      imageRateIndependent: true,
      imageRateMultiplier: 0.5,
      longContextPricingEnabled: false,
    });
    const model = makeModel({
      name: "gpt-image-1",
      pricing: {
        ...makeModel().pricing!,
        billingMode: "image",
        inputPrice: null,
        outputPrice: null,
        intervals: [
          iv({ tierLabel: "1K", perRequestPrice: 0.134 }),
          iv({ tierLabel: "2K", perRequestPrice: 0.2 }),
          iv({ tierLabel: "4K", perRequestPrice: 0.268 }),
        ],
      },
    });
    render(
      <PriceModelRow
        group={group}
        model={model}
        displayCurrency="CNY"
        usdToCnyRate={7.2}
        currencyMeta={CNY_META}
        groupRates={{ 1: 0.8 }}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );

    expect(screen.getByText("1K ¥0.067 / 张")).toBeInTheDocument();
    expect(screen.getByText("2K ¥0.10 / 张")).toBeInTheDocument();
    expect(screen.getByText("4K ¥0.134 / 张")).toBeInTheDocument();
    expect(screen.getByText("图片独立倍率 0.5×")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /按上下文阶梯计费/ }),
    ).toBeNull();
  });

  it("falls back to per-1M image output price without / 张 when no size tiers", () => {
    const group = makeGroup({
      imageRateIndependent: true,
      imageRateMultiplier: 0.5,
    });
    const model = makeModel({
      name: "img-tok",
      pricing: {
        ...makeModel().pricing!,
        billingMode: "image",
        inputPrice: null,
        outputPrice: null,
        imageOutputPrice: 0.00004,
      },
    });
    render(
      <PriceModelRow
        group={group}
        model={model}
        displayCurrency="CNY"
        usdToCnyRate={7.2}
        currencyMeta={CNY_META}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );
    expect(screen.getByText("图片输出 ¥20.00 / 1M")).toBeInTheDocument();
    expect(screen.queryByText(/\/ 张/)).toBeNull();
  });

  it("shows 480p/720p/1080p per-second prices and per_request tiers", () => {
    const group = makeGroup({
      videoRateIndependent: true,
      videoRateMultiplier: 2,
      rateMultiplier: 0.5,
    });
    const video = makeModel({
      name: "sora-2",
      pricing: {
        ...makeModel().pricing!,
        billingMode: "video",
        inputPrice: null,
        outputPrice: null,
        intervals: [iv({ tierLabel: "480p", perRequestPrice: 0.05 })],
      },
    });
    const { rerender } = render(
      <PriceModelRow
        group={group}
        model={video}
        displayCurrency="CNY"
        usdToCnyRate={7.2}
        currencyMeta={CNY_META}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );
    expect(screen.getByText("480p ¥0.10 / 秒")).toBeInTheDocument();

    const req = makeModel({
      name: "req-model",
      pricing: {
        ...makeModel().pricing!,
        billingMode: "per_request",
        inputPrice: null,
        outputPrice: null,
        intervals: [iv({ tierLabel: "Fast", perRequestPrice: 0.2 })],
      },
    });
    rerender(
      <PriceModelRow
        group={group}
        model={req}
        displayCurrency="CNY"
        usdToCnyRate={7.2}
        currencyMeta={CNY_META}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );
    expect(screen.getByText("Fast ¥0.10 / 次")).toBeInTheDocument();
  });

  it("shows official cache prices, official tiers, token image prices, effort badges, time pricing, and input-only", async () => {
    const group = makeGroup({ rateMultiplier: 0.8 });
    const model = makeModel({
      name: "claude-sonnet-4",
      longContextBasis: "marginal",
      pricing: {
        ...makeModel().pricing!,
        inputPrice: 0.000003,
        outputPrice: 0.000015,
        imageInputPrice: 0.000005,
        imageOutputPrice: 0.00002,
        reasoningEffortMultipliers: { high: 1.5, low: 0.8, max: 2 },
        intervals: [
          iv({ minTokens: 0, maxTokens: 200_000, inputPrice: 0.000003 }),
          iv({ minTokens: 200_000, maxTokens: null, inputPrice: 0.000006 }),
        ],
      },
      officialPricing: {
        inputPrice: 0.000003,
        outputPrice: 0.000015,
        cacheWritePrice: 0.00000375,
        cacheWrite1hPrice: 0.000006,
        cacheWrite12hPrice: null,
        cacheReadPrice: 0.0000003,
        intervals: [
          iv({
            minTokens: 0,
            maxTokens: 200_000,
            inputPrice: 0.000003,
            outputPrice: 0.000015,
          }),
          iv({
            minTokens: 200_000,
            maxTokens: null,
            inputPrice: 0.000006,
            outputPrice: 0.0000225,
          }),
        ],
      },
      timePricing: {
        weekdaysOnly: true,
        timezone: "Asia/Shanghai",
        periods: [
          {
            startTime: "00:30:00",
            endTime: "08:30:00",
            multiplier: 0.5,
          },
        ],
      },
    });
    const outsidePeriod = new Date("2026-12-25T10:00:00+08:00");
    const { rerender } = render(
      <PriceModelRow
        group={group}
        model={model}
        displayCurrency="CNY"
        usdToCnyRate={7.2}
        currencyMeta={CNY_META}
        now={outsidePeriod}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );

    expect(screen.getByText("超出部分计价")).toBeInTheDocument();
    expect(screen.getByText("图片输入 ¥4.00 / 1M")).toBeInTheDocument();
    expect(screen.getByText("图片输出 ¥16.00 / 1M")).toBeInTheDocument();
    expect(
      screen.getByText("官方缓存 写 $3.75 · 1h 写 $6.00 · 读 $0.30 / 1M"),
    ).toBeInTheDocument();
    expect(screen.getByText("low ×0.8")).toBeInTheDocument();
    expect(screen.getByText("high ×1.5")).toBeInTheDocument();
    expect(screen.getByText("max ×2")).toBeInTheDocument();
    expect(screen.getByText("工作日 00:30–08:30 ×0.5")).toBeInTheDocument();
    expect(
      screen.getByText(/输入 ¥1\.20 \/ 1M · 输出 ¥6\.00 \/ 1M/),
    ).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "官方分档（2 档）" }));
    expect(
      screen.getByText(/^输入 \$3\.00 \/ 1M · 输出 \$15\.00 \/ 1M/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^输入 \$6\.00 \/ 1M · 输出 \$22\.50 \/ 1M/),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "按上下文阶梯计费（2 档）" }),
    );
    expect(screen.getAllByText("≤200K").length).toBeGreaterThan(0);
    expect(screen.getAllByText(">200K").length).toBeGreaterThan(0);

    const embed = makeModel({
      name: "text-embedding-3-large",
      pricing: {
        ...makeModel().pricing!,
        inputPrice: 0.000001,
        outputPrice: null,
      },
    });
    rerender(
      <PriceModelRow
        group={group}
        model={embed}
        usdToCnyRate={7.2}
        currencyMeta={null}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );
    expect(screen.getByText("仅输入计费")).toBeInTheDocument();
    expect(screen.queryByText(/输出/)).toBeNull();
  });

  it("keeps native CNY official pricing unconverted and computes accurate discount badge", () => {
    const group = makeGroup({
      platform: "deepseek",
      rateMultiplier: 0.5,
    });
    const model = makeModel({
      name: "deepseek-chat",
      platform: "deepseek",
      pricing: {
        ...makeModel().pricing!,
        inputPrice: 0.000002,
        outputPrice: 0.000008,
      },
      officialPricing: {
        currency: "CNY",
        billingMode: "token",
        inputPrice: 0.000002,
        outputPrice: 0.000008,
        cacheWritePrice: null,
        cacheWrite1hPrice: null,
        cacheWrite12hPrice: null,
        cacheReadPrice: 0.0000002,
        perRequestPrice: null,
        intervals: [],
      },
    });
    render(
      <PriceModelRow
        group={group}
        model={model}
        displayCurrency="CNY"
        usdToCnyRate={7.2}
        currencyMeta={{
          walletCurrency: "CNY",
          walletUnitValue: 1,
          customerCurrency: "CNY",
          officialCurrency: "CNY",
          officialPlatformCurrencies: {},
          officialModelCurrencies: {},
        }}
        copiedModel={null}
        onCopyModel={vi.fn()}
      />,
    );

    expect(
      screen.getByText("官方 输入 ¥2.00 / 1M · 输出 ¥8.00 / 1M"),
    ).toBeInTheDocument();
    expect(screen.getByText("官方缓存 读 ¥0.20 / 1M")).toBeInTheDocument();
    expect(screen.getByText("约官方 5 折")).toBeInTheDocument();
    expect(screen.queryByText(/14\.40/)).toBeNull();
  });
});
