import { describe, expect, it } from "vitest";
import {
  CODEX_COMPRESSION_HOSTS,
  decideLocalRoutingOffer,
  isCodexCompressionEligibleProvider,
  isPortBindError,
} from "@/components/luchikey/localRoutingOffer";
import type { Provider, Settings } from "@/types";
import type { AppModeView } from "@/types/proxy";

const settings = (over: Partial<Settings> = {}) =>
  ({ firstRunNoticeConfirmed: true, ...over }) as Settings;

const mode = (over: Partial<AppModeView> = {}): AppModeView => ({
  mode: "direct",
  attached: false,
  routeProviderId: null,
  directProviderId: "luchikey-codex",
  ...over,
});

const codexProvider = (
  baseUrl?: string,
  over: Partial<Pick<Provider, "id" | "category">> = {},
): Pick<Provider, "id" | "category" | "settingsConfig"> => ({
  id: over.id ?? "p1",
  category: over.category,
  settingsConfig: baseUrl
    ? {
        config: `model_provider = "custom"\n[model_providers.custom]\nbase_url = "${baseUrl}"\n`,
      }
    : {},
});

describe("isCodexCompressionEligibleProvider", () => {
  it.each([...CODEX_COMPRESSION_HOSTS])(
    "accepts LuchiKey compression host %s (including uppercase & trailing dot)",
    (host) => {
      expect(
        isCodexCompressionEligibleProvider(codexProvider(`https://${host}/v1`)),
      ).toBe(true);
      expect(
        isCodexCompressionEligibleProvider(
          codexProvider(`https://${host.toUpperCase()}./v1`),
        ),
      ).toBe(true);
    },
  );

  it("rejects Official, third-party, spoofed suffix, and invalid URLs", () => {
    expect(isCodexCompressionEligibleProvider(undefined)).toBe(false);
    expect(
      isCodexCompressionEligibleProvider(
        codexProvider("https://sub2api.luchi.cc/v1", { category: "official" }),
      ),
    ).toBe(false);
    expect(
      isCodexCompressionEligibleProvider(
        codexProvider("https://api.openai.com/v1"),
      ),
    ).toBe(false);
    expect(
      isCodexCompressionEligibleProvider(
        codexProvider("https://sub2api.luchi.cc.evil.com/v1"),
      ),
    ).toBe(false);
    expect(
      isCodexCompressionEligibleProvider(
        codexProvider("ftp://sub2api.luchi.cc/v1"),
      ),
    ).toBe(false);
    expect(
      isCodexCompressionEligibleProvider(codexProvider("not-a-valid-url")),
    ).toBe(false);
  });

  it("falls back to fixed LuchiKey Codex provider id when base_url is absent", () => {
    expect(
      isCodexCompressionEligibleProvider(
        codexProvider(undefined, { id: "luchikey-codex" }),
      ),
    ).toBe(true);
    expect(
      isCodexCompressionEligibleProvider(
        codexProvider(undefined, { id: "other-codex" }),
      ),
    ).toBe(false);
  });
});

describe("decideLocalRoutingOffer", () => {
  it("waits while settings are loading", () => {
    expect(decideLocalRoutingOffer(undefined, mode(), true)).toBe("wait");
  });

  it("never acts before the welcome dialog is confirmed", () => {
    expect(
      decideLocalRoutingOffer(
        settings({ firstRunNoticeConfirmed: false }),
        mode(),
        true,
      ),
    ).toBe("skip");
    expect(
      decideLocalRoutingOffer(
        settings({
          firstRunNoticeConfirmed: false,
          codexAutoLocalRoutingPending: true,
        }),
        mode(),
        true,
      ),
    ).toBe("skip");
  });

  it("skips permanently once settled (not pending and already confirmed)", () => {
    expect(
      decideLocalRoutingOffer(
        settings({ localRoutingNoticeConfirmed: true }),
        mode(),
        true,
      ),
    ).toBe("skip");
  });

  it("waits for the codex mode query", () => {
    expect(decideLocalRoutingOffer(settings(), undefined, true)).toBe("wait");
    expect(
      decideLocalRoutingOffer(
        settings({
          localRoutingNoticeConfirmed: true,
          codexAutoLocalRoutingPending: true,
        }),
        undefined,
        true,
      ),
    ).toBe("wait");
  });

  it("silently marks users already routed or in stack mode", () => {
    expect(
      decideLocalRoutingOffer(settings(), mode({ mode: "route" }), false),
    ).toBe("mark");
    expect(
      decideLocalRoutingOffer(settings(), mode({ mode: "stack" }), false),
    ).toBe("mark");
    expect(
      decideLocalRoutingOffer(
        settings({
          localRoutingNoticeConfirmed: true,
          codexAutoLocalRoutingPending: true,
        }),
        mode({ mode: "route" }),
        false,
      ),
    ).toBe("mark");
  });

  it("skips when codex has no direct provider yet", () => {
    expect(
      decideLocalRoutingOffer(
        settings(),
        mode({ directProviderId: null }),
        undefined,
      ),
    ).toBe("skip");
    expect(
      decideLocalRoutingOffer(
        settings({
          localRoutingNoticeConfirmed: true,
          codexAutoLocalRoutingPending: true,
        }),
        mode({ directProviderId: null }),
        undefined,
      ),
    ).toBe("skip");
  });

  it("waits while provider list eligibility is unknown, and skips non-LuchiKey providers", () => {
    expect(decideLocalRoutingOffer(settings(), mode(), undefined)).toBe("wait");
    expect(decideLocalRoutingOffer(settings(), mode(), false)).toBe("skip");
    expect(
      decideLocalRoutingOffer(
        settings({
          localRoutingNoticeConfirmed: true,
          codexAutoLocalRoutingPending: true,
        }),
        mode(),
        false,
      ),
    ).toBe("skip");
  });

  it("auto-enables for brand-new installs when Codex activates a LuchiKey relay provider", () => {
    expect(
      decideLocalRoutingOffer(
        settings({
          localRoutingNoticeConfirmed: true,
          codexAutoLocalRoutingPending: true,
        }),
        mode(),
        true,
      ),
    ).toBe("auto");
  });

  it("asks an upgrading direct-mode user whose Codex points at LuchiKey relay", () => {
    expect(decideLocalRoutingOffer(settings(), mode(), true)).toBe("ask");
  });

  it("includes luchikeyai.com and app.luchikey.org in CODEX_COMPRESSION_HOSTS (M3-09)", () => {
    expect(CODEX_COMPRESSION_HOSTS.has("luchikeyai.com")).toBe(true);
    expect(CODEX_COMPRESSION_HOSTS.has("app.luchikey.org")).toBe(true);
    expect(
      isCodexCompressionEligibleProvider(
        codexProvider("https://luchikeyai.com/v1"),
      ),
    ).toBe(true);
  });

  it("detects port conflict errors cleanly for 1-click free port repair (M3-06)", () => {
    expect(isPortBindError("BindFailed: address already in use")).toBe(true);
    expect(isPortBindError("port 15721 in use")).toBe(true);
    expect(isPortBindError("端口 15721 已被占用")).toBe(true);
    expect(isPortBindError("permission denied")).toBe(false);
  });
});
