import { beforeEach, describe, expect, it } from "vitest";
import { HUB_FEATURES } from "@/components/luchikey/hub/hubFeatures";
import {
  matchesSearch,
  readRecentFeatures,
  rememberRecentFeature,
  searchTextOf,
  visibleFeatures,
} from "@/components/luchikey/hub/hubSearch";
import { hubFlagsOf } from "@/components/luchikey/hub/useHubItems";
import { RELAY_CONSOLE_PAGES } from "@/config/edition";
import type { GatewaySettings } from "@/lib/api/relayUsage";

const ALL_FLAGS = {
  lotteryEnabled: true,
  affiliateEnabled: true,
  supportTicketsEnabled: true,
  subscriptionEnabled: true,
  paymentEnabled: true,
  mcpEnabled: true,
  modelPlazaEnabled: true,
  availableChannelsEnabled: true,
  channelMonitorEnabled: true,
  pelicanShowcaseEnabled: true,
};

const ids = (features: readonly { id: string }[]) => features.map((f) => f.id);

describe("hub feature registry", () => {
  it("has unique ids and points console entries at known pages", () => {
    const all = ids(HUB_FEATURES);
    expect(new Set(all).size).toBe(all.length);
    for (const feature of HUB_FEATURES) {
      if (feature.target.type === "console") {
        expect(RELAY_CONSOLE_PAGES).toHaveProperty(feature.target.page);
        expect(feature.kind).toBe("console");
      }
      expect(feature.labelKey).toBe(`luchikey.hub.f.${feature.id}.label`);
    }
  });

  it("covers every user-facing web console route and avoids hardcoded speculative future model strings (UX-12)", () => {
    const all = ids(HUB_FEATURES);
    for (const id of [
      "dashboard",
      "keys",
      "keyUsage",
      "usage",
      "prices",
      "modelPlaza",
      "availableChannels",
      "status",
      "pelican",
      "topUp",
      "orders",
      "invoices",
      "billingLedger",
      "redeem",
      "coupons",
      "subscriptions",
      "membership",
      "checkin",
      "lottery",
      "affiliate",
      "tickets",
      "profile",
      "accountSessions",
      "securityRecords",
      "mcpAccess",
      "qqbot",
      "batchImage",
      "tutorial",
      "videoTutorial",
      "tutorialClaudeCode",
      "tutorialCodex",
      "tutorialCodexImage",
      "apiDocs",
      "switchLanguage",
      "settingsRouting",
      "settingsNetwork",
      "settingsData",
      "settingsAbout",
    ]) {
      expect(all).toContain(id);
    }

    const allKeywords = HUB_FEATURES.flatMap((feature) => feature.keywords);
    for (const stale of [
      "gpt-6.2-sol",
      "gpt-6.3-astra",
      "gemini-3.8-flash",
      "gemini-4-hydrogen",
    ]) {
      expect(allKeywords).not.toContain(stale);
    }

    const toggleTheme = HUB_FEATURES.find((f) => f.id === "toggleTheme");
    expect(toggleTheme?.target).toEqual({
      type: "action",
      action: "toggleTheme",
    });
  });

  it("hides features whose gateway switch is off", () => {
    const on = ids(
      visibleFeatures(HUB_FEATURES, { signedIn: true, flags: ALL_FLAGS }),
    );
    const off = ids(
      visibleFeatures(HUB_FEATURES, {
        signedIn: true,
        flags: {
          ...ALL_FLAGS,
          lotteryEnabled: false,
          paymentEnabled: false,
          availableChannelsEnabled: false,
        },
      }),
    );
    expect(on).toContain("lottery");
    expect(on).toContain("topUp");
    expect(on).toContain("availableChannels");
    expect(off).not.toContain("lottery");
    expect(off).not.toContain("topUp");
    expect(off).not.toContain("availableChannels");
    expect(on).toContain("coupons");
    expect(off).not.toContain("coupons");
    // 订单不看支付开关：订阅单要在这里继续付，已付的单要能看、能退款
    expect(on).toContain("orders");
    expect(off).toContain("orders");
    // 设置没取到时：带开关的都不显示，不带开关的照常
    const unknown = ids(
      visibleFeatures(HUB_FEATURES, { signedIn: true, flags: {} }),
    );
    expect(unknown).not.toContain("affiliate");
    expect(unknown).toContain("redeem");
  });

  it("puts sign-in first and hides account features when signed out", () => {
    const signedOut = ids(
      visibleFeatures(HUB_FEATURES, { signedIn: false, flags: ALL_FLAGS }),
    );
    expect(signedOut[0]).toBe("signIn");
    expect(signedOut).not.toContain("keys");
    expect(signedOut).not.toContain("checkin");
    expect(signedOut).toContain("prices");
    expect(signedOut).toContain("contact");

    const signedIn = ids(
      visibleFeatures(HUB_FEATURES, { signedIn: true, flags: ALL_FLAGS }),
    );
    expect(signedIn).not.toContain("signIn");
    expect(signedIn).toContain("keys");
  });

  it("keeps palette-only entries out of the page", () => {
    const context = { signedIn: true, flags: ALL_FLAGS };
    expect(ids(visibleFeatures(HUB_FEATURES, context))).not.toContain(
      "toggleTheme",
    );
    expect(
      ids(visibleFeatures(HUB_FEATURES, context, { includePaletteOnly: true })),
    ).toContain("toggleTheme");
  });

  it("merges 降智检测 into the native 鹈鹕测智 page behind its switch", () => {
    expect(ids(HUB_FEATURES)).not.toContain("degradationCheck");
    const pelican = HUB_FEATURES.find((feature) => feature.id === "pelican");
    expect(pelican).toMatchObject({
      kind: "native",
      target: { type: "page", page: "lkPelican" },
      access: "account",
      flag: "pelicanShowcaseEnabled",
    });
    const search = (query: string, flags: typeof ALL_FLAGS) =>
      ids(
        visibleFeatures(HUB_FEATURES, { signedIn: true, flags }).filter(
          (feature) => matchesSearch(searchTextOf(feature, "", ""), query),
        ),
      );
    expect(search("降智", ALL_FLAGS)).toEqual(["pelican"]);
    expect(search("jzjc", ALL_FLAGS)).toEqual(["pelican"]);
    expect(
      search("降智", { ...ALL_FLAGS, pelicanShowcaseEnabled: false }),
    ).toEqual([]);
    // 原生页要登录：没登录时不显示
    expect(
      ids(visibleFeatures(HUB_FEATURES, { signedIn: false, flags: ALL_FLAGS })),
    ).not.toContain("pelican");
  });

  it("reads the switches from the public settings", () => {
    expect(hubFlagsOf(undefined)).toEqual({});
    const flags = hubFlagsOf({
      lotteryEnabled: true,
      affiliateEnabled: false,
      supportTicketsEnabled: true,
      subscriptionEnabled: false,
      paymentEnabled: true,
      paymentBalanceDisabled: true,
      mcpEnabled: false,
      modelPlazaEnabled: true,
      availableChannelsEnabled: false,
      channelMonitorEnabled: true,
      pelicanShowcaseEnabled: false,
    } as GatewaySettings);
    expect(flags.lotteryEnabled).toBe(true);
    expect(flags.affiliateEnabled).toBe(false);
    expect(flags.availableChannelsEnabled).toBe(false);
    // 关了余额直充：充值、优惠券也不显示（订单不看这个开关）
    expect(flags.paymentEnabled).toBe(false);
  });
});

describe("hub search", () => {
  it("matches every word, case-insensitively", () => {
    expect(matchesSearch("充值 扫码付款 cz top up", "")).toBe(true);
    expect(matchesSearch("充值 扫码付款 cz top up", "CZ")).toBe(true);
    expect(matchesSearch("充值 扫码付款 cz top up", "top  up")).toBe(true);
    expect(matchesSearch("充值 扫码付款 cz top up", "top 兑换")).toBe(false);
  });
});

describe("recent features", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the latest five without duplicates", () => {
    for (const id of ["a", "b", "c", "d", "e", "f", "b"]) {
      rememberRecentFeature(id);
    }
    expect(readRecentFeatures()).toEqual(["b", "f", "e", "d", "c"]);
  });

  it("ignores broken stored values", () => {
    localStorage.setItem("luchikey.hub.recent", "{not json");
    expect(readRecentFeatures()).toEqual([]);
    localStorage.setItem("luchikey.hub.recent", JSON.stringify([1, "x"]));
    expect(readRecentFeatures()).toEqual(["x"]);
  });
});
