import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_WORDING_BY_LANG,
  BRAND_NAME,
  EDITION_MESSAGES,
  ENGLISH_APP_WORDING,
  brandResources,
  brandText,
  editionTranslation,
} from "@/i18n/brand";
import de from "@/i18n/locales/de.json";
import en from "@/i18n/locales/en.json";
import ja from "@/i18n/locales/ja.json";
import ko from "@/i18n/locales/ko.json";
import ru from "@/i18n/locales/ru.json";
import tr from "@/i18n/locales/tr.json";
import zh from "@/i18n/locales/zh.json";
import zhTW from "@/i18n/locales/zh-TW.json";

// 这个文件里的「CC Switch」「.cc-switch」是测试输入，luchikey/rebrand.mjs 不改写它

const LOCALES = { de, en, ja, ko, ru, tr, zh, "zh-TW": zhTW } as const;

function strings(node: unknown, pathSoFar = ""): Array<[string, string]> {
  if (typeof node === "string") return [[pathSoFar, node]];
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([key, child]) =>
      strings(child, pathSoFar ? `${pathSoFar}.${key}` : key),
    );
  }
  return [];
}

describe("brandText", () => {
  it("renames the app in running text", () => {
    expect(brandText("欢迎使用 CC Switch")).toBe("欢迎使用 LuchiKey");
    expect(brandText("CC Switch 和 CC Switch")).toBe("LuchiKey 和 LuchiKey");
    // 带连字符的写法在语言包里只有德语的复合词用，也是界面文案
    expect(brandText("CC-Switch-Ordner", "de")).toBe("LuchiKey-Ordner");
    expect(brandText("CC-Switch 未安装")).toBe("LuchiKey 未安装");
  });

  it("calls the app 本应用 in Chinese running text, without the spaces around the name", () => {
    // 中转站也叫 LuchiKey：行文里写品牌名会分不清说的是应用还是中转站
    expect(brandText("CC Switch 读取 {{path}} 下的会话数据", "zh")).toBe(
      "本应用读取 {{path}} 下的会话数据",
    );
    expect(brandText("请求不再经过 CC Switch。", "zh")).toBe(
      "请求不再经过本应用。",
    );
    expect(brandText("模型配置（CC Switch 格式）", "zh")).toBe(
      "模型配置（本应用格式）",
    );
    // 挨着的不是汉字时空格留着
    expect(brandText("设置 · CC Switch 有新版本", "zh")).toBe(
      "设置 · 本应用有新版本",
    );
    expect(brandText("請求不再經過 CC Switch。", "zh-TW")).toBe(
      "請求不再經過本應用程式。",
    );
    // 其他语言保持品牌名
    expect(brandText("Quit CC Switch", "en")).toBe("Quit LuchiKey");
    expect(brandText("CC Switch を終了", "ja")).toBe("LuchiKey を終了");
  });

  it("fixes the Turkish case suffix that followed the old name", () => {
    expect(brandText("CC Switch'ten çık", "tr")).toBe("LuchiKey'den çık");
    expect(brandText("CC Switch’te saklanır", "tr")).toBe(
      "LuchiKey’de saklanır",
    );
    expect(brandText("CC Switch’teki kayıt", "tr")).toBe("LuchiKey’deki kayıt");
    expect(brandText("CC Switch’in ayarları", "tr")).toBe(
      "LuchiKey’in ayarları",
    );
    expect(brandText("CC Switch'yi", "tr")).toBe("LuchiKey'i");
  });

  it("rewrites upstream download domain to static.luchikey.com/luchikey-switch", () => {
    expect(brandText("Download from dl.ccswitch.io/latest.json")).toBe(
      "Download from static.luchikey.com/luchikey-switch/latest.json",
    );
  });

  it("rewrites Hermes builtin example placeholder cc-switch-{{key}}", () => {
    expect(brandText("请换一个标识，例如 cc-switch-{{key}}。", "zh")).toBe(
      "请换一个标识，例如 luchikey-{{key}}。",
    );
    expect(
      brandText("Use a different key, e.g. cc-switch-{{key}}.", "en"),
    ).toBe("Use a different key, e.g. luchikey-{{key}}.");
  });

  it("renames the data directory wherever a path mentions it", () => {
    expect(brandText("备份到 ~/.cc-switch/backups")).toBe(
      "备份到 ~/.luchikey-switch/backups",
    );
    expect(brandText("`~/.cc-switch`")).toBe("`~/.luchikey-switch`");
    expect(brandText("覆盖 cc-switch.exe 即可")).toBe(
      "覆盖 luchikey-switch.exe 即可",
    );
    expect(brandText("C:\\Users\\me\\.cc-switch\\cc-switch.db")).toBe(
      "C:\\Users\\me\\.luchikey-switch\\cc-switch.db",
    );
  });

  it("leaves identifiers that merely start with the directory name", () => {
    // Codex 会话里记着的 provider id、项目目录里的同步标记文件
    expect(brandText("[model_providers.cc-switch-official]")).toBe(
      "[model_providers.cc-switch-official]",
    );
    // 早期版本的改道表 id：TOML 键路径，前面紧跟字母
    expect(brandText("[model_providers.cc-switch]")).toBe(
      "[model_providers.cc-switch]",
    );
    expect(brandText(".cc-switch-profile-sync.json")).toBe(
      ".cc-switch-profile-sync.json",
    );
    expect(brandText("cc-switch.db")).toBe("cc-switch.db");
    expect(brandText("ccswitch://v1/import")).toBe("ccswitch://v1/import");
  });

  it("is idempotent", () => {
    for (const language of [undefined, "zh", "zh-TW", "tr", "de"]) {
      const once = brandText("CC Switch 的数据在 ~/.cc-switch", language);
      expect(brandText(once, language)).toBe(once);
    }
  });
});

describe("brandResources", () => {
  it("rewrites nested strings without touching the input", () => {
    const input = {
      title: "CC Switch",
      nested: { hint: "见 ~/.cc-switch", count: 3, list: ["CC Switch", true] },
    };
    const output = brandResources(input);
    expect(output).toEqual({
      title: "LuchiKey",
      nested: {
        hint: "见 ~/.luchikey-switch",
        count: 3,
        list: ["LuchiKey", true],
      },
    });
    expect(input.title).toBe("CC Switch");
    expect(input.nested.list[0]).toBe("CC Switch");
  });
});

describe("editionTranslation", () => {
  it.each(Object.entries(LOCALES))(
    "%s: no upstream app name or data directory is left in any string",
    (language, upstream) => {
      const leftovers = strings(editionTranslation(language, upstream)).filter(
        ([, text]) =>
          /CC[ -]Switch/.test(text) ||
          /(?<![\w])\.cc-switch(?![-\w])/.test(text),
      );
      expect(leftovers).toEqual([]);
    },
  );

  it("shows the brand name where a name belongs, and 本应用 in Chinese sentences", () => {
    const zhText = editionTranslation("zh", zh) as Record<string, any>;
    expect(zhText.app.title).toBe(BRAND_NAME);
    expect(zhText.opencode.headerValuePlaceholder).toBe(BRAND_NAME);
    expect(zhText.firstRunNotice.title).toBe("欢迎使用 LuchiKey");
    // 同时提到应用和中转站的句子不再自相矛盾
    expect(zhText.mode.help.direct).toContain("本应用不经手任何请求");
    expect(zhText.mode.dialog.exitLead).toBe(
      "{{app}} 会直接连接 {{provider}}，请求不再经过本应用。",
    );
    expect(zhText.sessionManager.helpBody).toMatch(/^本应用读取/);
    const zhTwText = editionTranslation("zh-TW", zhTW) as Record<string, any>;
    expect(zhTwText.app.title).toBe(BRAND_NAME);
    expect(zhTwText.mode.dialog.exitLead).toContain("本應用程式");
  });

  it("rewrites the ambiguous English sentences to say this app", () => {
    const enText = editionTranslation("en", en) as Record<string, any>;
    expect(enText.mode.dialog.exitLead).toBe(
      "{{app}} will connect to {{provider}} directly; requests no longer go through this app.",
    );
    expect(enText.sessionManager.helpBody).toMatch(/^This app reads/);
    // 别的语言不套用英文的改写
    const jaText = editionTranslation("ja", ja) as Record<string, any>;
    expect(jaText.mode.dialog.exitLead).not.toContain("this app");
  });

  it("only rewrites localized app-wording sentences that upstream still has, with matching placeholders", () => {
    const placeholders = (text: string) =>
      (text.match(/\{\{\w+\}\}/g) ?? []).sort();
    const expectedKeys = strings(ENGLISH_APP_WORDING)
      .map(([key]) => key)
      .sort();

    for (const [language, wording] of Object.entries(APP_WORDING_BY_LANG)) {
      const locale = LOCALES[language as keyof typeof LOCALES];
      expect(locale, `unsupported language ${language}`).toBeTruthy();
      const upstream = new Map(strings(locale));
      const wordingKeys = strings(wording)
        .map(([key]) => key)
        .sort();
      expect(wordingKeys, language).toEqual(expectedKeys);

      const translated = new Map(strings(editionTranslation(language, locale)));
      for (const [key, text] of strings(wording)) {
        const original = upstream.get(key);
        expect(
          original,
          `${language} ${key} is no longer in locale`,
        ).toBeTruthy();
        expect(
          original,
          `${language} ${key} no longer names the app`,
        ).toContain("CC Switch");
        expect(placeholders(text), `${language} ${key}`).toEqual(
          placeholders(original ?? ""),
        );
        expect(text, `${language} ${key}`).not.toContain("LuchiKey");
        expect(text, `${language} ${key}`).not.toContain("CC Switch");
        expect(translated.get(key), `${language} ${key}`).toBe(text);
      }
    }
  });

  it("keeps every upstream key", () => {
    const upstreamKeys = strings(zh).map(([key]) => key);
    const editionKeys = new Set(
      strings(editionTranslation("zh", zh)).map(([key]) => key),
    );
    expect(upstreamKeys.filter((key) => !editionKeys.has(key))).toEqual([]);
  });

  it("adds this edition's texts in Simplified, Traditional and English", () => {
    for (const language of ["zh", "zh-TW", "en"] as const) {
      const translation = editionTranslation(
        language,
        LOCALES[language],
      ) as Record<string, any>;
      expect(translation.luchikey).toEqual(EDITION_MESSAGES[language].luchikey);
      expect(translation.firstRunNotice.title).toContain("LuchiKey");
      expect(translation.providerForm.partnerPromotion.luchikey).toBeTruthy();
      // 上游的同级键还在
      expect(translation.providerForm.partnerPromotion.kimi).toBeTruthy();
      expect(translation.firstRunNotice.bodyOfficial).toBeTruthy();
    }
  });

  it("gives other languages the new texts in English and keeps their own", () => {
    const translation = editionTranslation("ja", ja) as Record<string, any>;
    expect(translation.luchikey).toEqual(EDITION_MESSAGES.en.luchikey);
    // 上游已有的键不被英文覆盖，只换了应用名
    expect(translation.firstRunNotice.title).toBe(
      brandText((ja as Record<string, any>).firstRunNotice.title),
    );
    expect(translation.firstRunNotice.title).not.toBe(
      (EDITION_MESSAGES.en.firstRunNotice as Record<string, string>).title,
    );
    expect(translation.settings.importExportHint).toBe(
      brandText((ja as Record<string, any>).settings.importExportHint, "ja"),
    );
    expect(translation.settings.portableUpdateHint).toBe(
      brandText((ja as Record<string, any>).settings.portableUpdateHint, "ja"),
    );
    expect(translation.settings.importExportHint).not.toBe(
      (EDITION_MESSAGES.en.settings as Record<string, string>).importExportHint,
    );
    expect(translation.settings.advanced.logConfig.exportBundle).toBeTruthy();
    // 5 newly added keys must be injected into non-zh/en languages via NEW_KEYS_ONLY
    expect(translation.autoUpdate.downloadFailed).toBe(
      "Failed to download update",
    );
    expect(translation.firstRunNotice.dismissForSession).toBe("Close for now");
    expect(translation.settings.goToDownloadVersion).toBe(
      "Download v{{version}}",
    );
    expect(translation.settings.manualUpdateHintLinux).toContain(".deb");
    expect(translation.settings.portableUpdateHintLinux).toContain(
      "portable.ini",
    );
    expect(translation.mode.roleBindingsEmptyMembers).toContain(
      "{{providers}}",
    );
    expect(translation.mode.roleBindingsConfigureModels).toBe(
      "Configure models",
    );
  });

  it("defines the same message keys in all three written languages", () => {
    const keysOf = (messages: unknown) =>
      strings(messages)
        .map(([key]) => key)
        .sort();
    expect(keysOf(EDITION_MESSAGES["zh-TW"])).toEqual(
      keysOf(EDITION_MESSAGES.zh),
    );
    expect(keysOf(EDITION_MESSAGES.en)).toEqual(keysOf(EDITION_MESSAGES.zh));
  });

  it("keeps interpolation placeholders consistent across languages", () => {
    const placeholders = (text: string) =>
      (text.match(/\{\{\w+\}\}/g) ?? []).sort();
    const allowedOverrides: Record<string, string[]> = {
      "en luchikey.pricing.officialDiscount": ["{{percent}}"],
    };
    const zhStrings = new Map(strings(EDITION_MESSAGES.zh));
    for (const language of ["zh-TW", "en"] as const) {
      for (const [key, text] of strings(EDITION_MESSAGES[language])) {
        const expected =
          allowedOverrides[`${language} ${key}`] ??
          placeholders(zhStrings.get(key) ?? "");
        expect(placeholders(text), `${language} ${key}`).toEqual(expected);
      }
    }
  });
  it("overrides navigation and authCenter wording only for written languages", () => {
    const zhOut = editionTranslation("zh", zh) as Record<string, any>;
    expect(zhOut.settings.general.goToApps).toContain("更多工具");
    expect(zhOut.appsPage.showInSidebar).toContain("接入工具");
    expect(zhOut.authCenter.group.copilotHelp).not.toContain("Claude Desktop");

    const jaOut = editionTranslation("ja", ja) as Record<string, any>;
    expect(jaOut.appsPage.showInSidebar).toBe(
      (ja as Record<string, any>).appsPage.showInSidebar,
    );
  });

  it("enforces LuchiKey terminology, USD balance-fee currency, parameterized gateway rate, and zh-TW localization hygiene", () => {
    const zhLk = EDITION_MESSAGES.zh.luchikey as Record<string, any>;
    const zhTwLk = EDITION_MESSAGES["zh-TW"].luchikey as Record<string, any>;
    const enLk = EDITION_MESSAGES.en.luchikey as Record<string, any>;

    // C-P0-3: no misleading "优先抵扣 / 签到赠送先扣" copy
    expect(zhLk.checkin.usageHint).not.toContain("优先抵扣");
    expect(zhLk.walletBreakdown.permanentHint).not.toContain("签到赠送先扣");
    expect(zhTwLk.checkin.usageHint).not.toContain("優先抵扣");
    expect(zhTwLk.walletBreakdown.permanentHint).not.toContain("簽到贈送先扣");
    expect(enLk.checkin.usageHint).not.toContain(
      "pays for pay-as-you-go groups first",
    );
    expect(enLk.walletBreakdown.permanentHint).not.toContain("spent first");

    // HV-P1-4: Relay terminology, USD balance-fee currency, parameterized {{rate}}%
    expect(enLk.invoices.sources.gatewayShort).toBe("Relay");
    expect(enLk.invoices.sources.gateway).toContain("Relay");
    expect(enLk.invoices.sources.gateway).toContain("{{rate}}%");
    expect(zhLk.invoices.sources.gateway).toContain("{{rate}}%");
    expect(zhTwLk.invoices.sources.gateway).toContain("{{rate}}%");
    expect(enLk.invoices.apply.balanceAfterLabel).toBe("Relay balance change");
    expect(enLk.shopOrders.tabGateway).toBe("Relay orders");
    expect(enLk.billingLedger.totalRecharged).toContain("Total topped up");
    expect(zhLk.invoices.errors.INVOICE_BALANCE_NOT_ENOUGH_FEE).toContain(
      "${{fee}}",
    );
    expect(zhTwLk.invoices.errors.INVOICE_BALANCE_NOT_ENOUGH_FEE).toContain(
      "${{fee}}",
    );
    expect(enLk.invoices.errors.INVOICE_BALANCE_NOT_ENOUGH_FEE).toContain(
      "${{fee}}",
    );

    // HV-P2-2: zh-TW time window & Mainland terminology fixes
    expect(zhTwLk.status.range.v1Label).not.toContain("視窗");
    expect(zhTwLk.statusV2.bootstrap.body).not.toContain("視窗");
    expect(zhTwLk.statusV2.trend.emptyTitle).not.toContain("視窗");
    expect(zhTwLk.usageApi.params.end_time).not.toContain("視窗");
    expect(zhTwLk.usageApi.csvHelp).not.toContain("視窗");
    expect(zhTwLk.usageApi.overlap).not.toContain("視窗");
    expect(zhTwLk.shopOrders.cardCodeLabel).toBe("兌換序號");
    expect(zhTwLk.shopOrders.statusDelivered).toBe("已發放");
    expect(zhTwLk.billingLedger.types.concurrency).toBe("並行額度");
    expect(zhTwLk.billingLedger.types.admin_concurrency).toBe("管理員並行");

    // Cycle 3 visual P2-8: lottery retryHint cleanly separates {{error}} from recovery hint
    expect(zhLk.lottery.retryHint).toMatch(/^\{\{error\}\}。/);
    expect(zhTwLk.lottery.retryHint).toMatch(/^\{\{error\}\}。/);
    expect(enLk.lottery.retryHint).toMatch(/^\{\{error\}\} — /);

    // Verify all Cycle 1 coordinated keys (#568, #575, #576) exist as non-empty strings across all 3 locales
    const requiredCycle1Keys = [
      "luchikey.tools.codexImageSiteDefault",
      "luchikey.subscriptions.viewAction",
      "luchikey.usageCharts.models.requests",
      "luchikey.usageCharts.models.requests_one",
      "luchikey.usageCharts.models.requests_other",
      "luchikey.usageCharts.models.empty",
      "luchikey.usageCharts.models.loadError",
      "luchikey.hub.palette.mirrorPickerTitle",
      "luchikey.hub.palette.modelNotConfigured",
      "luchikey.hub.palette.goToHomeSetup",
      "luchikey.hub.f.allFeatures.label",
      "luchikey.hub.f.switchMirror.label",
      "luchikey.hub.f.networkSelfCheck.label",
      "luchikey.hub.f.auth.label",
      "luchikey.hub.f.toolClaude.label",
      "luchikey.hub.f.toolCodex.label",
      "luchikey.hub.f.toolGemini.label",
      "luchikey.hub.f.signOut.label",
      "luchikey.keyTools.elsewhere.blockLabels.envVars",
      "luchikey.keyTools.elsewhere.blockLabels.codexAuthLegacy",
      "luchikey.keyTools.elsewhere.blockLabels.tempUseOnly",
      "luchikey.keyTools.elsewhere.blockLabels.geminiModelComment",
      "luchikey.keyTools.elsewhere.blockLabels.curlListModels",
      "luchikey.keyTools.elsewhere.blockLabels.curlChat",
      "luchikey.keyTools.elsewhere.blockLabels.pythonSdk",
      "luchikey.keyTools.elsewhere.blockLabels.nodeSdk",
      "luchikey.keyTools.allowedModels.partialUnavailable",
      "luchikey.keyTools.allowedModels.outOfGroupHint",
      "luchikey.keyTools.allowedModels.pruneIncompatible",
      "luchikey.keyTools.allowedModels.outOfGroupTag",
      "luchikey.keyTools.allowedModels.outOfGroupSaveError",
      "luchikey.keyTools.groupQuick.incompatibleModels",
      "luchikey.keyTools.groupQuick.unverifiedModels",
      "luchikey.keyTools.groupQuick.clearModelsOption",
      "luchikey.keyTools.groupQuick.openEdit",
      "luchikey.keyTools.groupQuick.submitClearModels",
      "luchikey.keyTools.recoverNotice.inactiveExpired",
      "luchikey.pricing.currencyToggleLabel",
      "luchikey.pricing.currencyUsdNote",
      "luchikey.usage.export.serverCancelHint",
      "luchikey.usage.trend.zeroCost",
      "luchikey.usage.trend.zeroMetric",
      "luchikey.usage.trend.switchMetric",
      "luchikey.usageApi.curlWindowsNote",
      "luchikey.status.degradation.reasonPrefix",
      "luchikey.statusV2.overviewScope",
      "luchikey.statusV2.trend.ttftEmptyTitle",
      "luchikey.statusV2.trend.ttftEmptyHint",
      "luchikey.pay.method.binance_pay",
      "luchikey.pay.method.okx_pay",
      "luchikey.tickets.categoryLabels.api",
      "luchikey.tickets.categoryLabels.billing",
      "luchikey.checkinPolicy.blockedDevice",
      "luchikey.checkinPolicy.blockedPayment",
      "luchikey.checkinPolicy.blockedGeneric",
      "luchikey.checkinPolicy.hybridUsageHint",
      "luchikey.checkinPolicy.qualifyingPrincipal",
      "luchikey.checkinPolicy.spendableCheckin",
      "luchikey.checkinPolicy.principalUnlockNotice",
      "luchikey.checkinPolicy.zeroCapNotice",
      "luchikey.checkinPolicy.zeroCapNoticeNoMin",
      "luchikey.checkinPolicy.capExhaustedNotice",
      "luchikey.checkinPolicy.goRecharge",
      "luchikey.checkinPolicy.milestoneFallback",
      "luchikey.checkinPolicy.milestoneNeedPaid",
      "luchikey.checkinPolicy.milestoneCapNote",
      "luchikey.shopOrders.statusAwaitingDelivery",
      "luchikey.shopOrders.statusProcessing",
      "luchikey.shopOrders.statusDelivering",
      "luchikey.shopOrders.statusRefunding",
      "luchikey.shopOrders.statusFailed",
      "luchikey.shopOrders.filterLabel",
      "luchikey.shopOrders.filterAll",
      "luchikey.shopOrders.filterInvoicable",
      "luchikey.shopOrders.emptyInvoicable",
      "luchikey.shopOrders.unavailableGuide",
      "luchikey.shopOrders.revealCode",
      "luchikey.shopOrders.hideCode",
      "luchikey.shopOrders.walletPaid",
      "luchikey.shopOrders.refundedAmount",
      "luchikey.shopOrders.hasRefundRecord",
      "luchikey.shopOrders.openRedemptionFailed",
      "luchikey.shopOrders.viewInvoiceAria",
      "luchikey.invoices.apply.defaultItemName",
      "luchikey.invoices.apply.removeOrder",
      "luchikey.invoices.detail.copyField",
      "luchikey.invoices.detail.feeRefundRefLine",
      "luchikey.invoices.detail.feeRefundNoteLine",
      "luchikey.invoices.detail.refundNoteBalance",
      "luchikey.invoices.detail.refundNoteAuto",
      "luchikey.invoices.detail.refundNoteManual",
      "luchikey.invoices.detail.refundNoteCancelled",
      "luchikey.invoices.detail.refundNoteRejected",
      "luchikey.invoices.detail.refundNoteVoided",
      "luchikey.invoices.orders.submitTicket",
      "luchikey.invoices.orders.preCutoffTicketTitle",
      "luchikey.invoices.orders.preCutoffTicketBody",
      "luchikey.invoices.errors.SHOP_BRIDGE_NOT_CONFIGURED",
      "luchikey.errors.checkinInactivityReset",
      "luchikey.pay.reason.PAYMENT_METHOD_CURRENCY_CONFLICT",
      "luchikey.pay.reason.PAYMENT_SUBTYPE_REQUIRED",
      "luchikey.pay.reason.PAYMENT_PROVIDER_UNAVAILABLE",
      "luchikey.pay.reason.PAYMENT_TYPE_NOT_SUPPORTED",
      "luchikey.pay.reason.PAYMENT_ORDER_NOT_FOUND",
      "luchikey.pay.reason.REFUND_DISABLED",
      "luchikey.pay.reason.REFUND_AMOUNT_EXCEEDED",
      "luchikey.pay.reason.COUPON_REQUEST_CHANGED",
      "luchikey.pay.reason.BINANCE_COUPON_UNSUPPORTED",
      "luchikey.pay.reason.OKX_COUPON_UNSUPPORTED",
      "luchikey.orders.alreadyPaidInvoiceFee",
      "luchikey.orders.alreadyPaidSubscription",
      "luchikey.orders.verifyCreditingSubscription",
      "luchikey.walletBreakdown.permanentHintHybrid",
      "luchikey.walletBreakdown.bonusSpendableLocked",
      "luchikey.walletBreakdown.bonusLockedHint",
      "luchikey.walletBreakdown.bonusLockedHintNoPrincipal",
      "luchikey.affiliate.unlockTitle",
      "luchikey.affiliate.unlockMet",
      "luchikey.affiliate.unlockGap",
      "luchikey.affiliate.unlockProgressAria",
      "luchikey.affiliate.unlockSummary",
      "luchikey.affiliate.inviteeRewardsTitle",
      "luchikey.affiliate.inviteeSignupBalanceUnlimited",
      "luchikey.affiliate.inviteeSignupBalanceLimited",
      "luchikey.affiliate.inviteeSignupBalanceExhausted",
      "luchikey.affiliate.inviteeCouponFixed",
      "luchikey.affiliate.inviteeCouponPercent",
      "luchikey.affiliate.inviteeCouponPercentWithCap",
      "luchikey.affiliate.inviteeCouponBonus",
      "luchikey.affiliate.howPerInviteeCap",
      "luchikey.affiliate.howThresholdMet",
      "luchikey.affiliate.howThresholdGap",
      "luchikey.affiliate.howThresholdGeneral",
      "luchikey.affiliate.inviteeCapReached",
      "luchikey.tickets.errors.statusInvalid",
      "luchikey.lottery.invite.linkUnavailable",
      "luchikey.setup.desktopNeedsRouting",
      "mode.roleBindingsEmptyMembers",
      "mode.roleBindingsConfigureModels",
      "luchikey.keyTools.clipboardFallbackWarning",
      "luchikey.keyTools.elsewhere.codexCatalogLabel",
      "luchikey.keyTools.elsewhere.openDocsFailed",
      "luchikey.wallet.catfk",
      "luchikey.wallet.catfkHint",
      "luchikey.shopOrders.claimGuest.trigger",
      "luchikey.shopOrders.claimGuest.required",
      "luchikey.shopOrders.claimGuest.success",
      "luchikey.shopOrders.claimGuest.title",
      "luchikey.shopOrders.claimGuest.description",
      "luchikey.shopOrders.claimGuest.orderNoLabel",
      "luchikey.shopOrders.claimGuest.orderNoPlaceholder",
      "luchikey.shopOrders.claimGuest.emailLabel",
      "luchikey.shopOrders.claimGuest.emailPlaceholder",
      "luchikey.shopOrders.claimGuest.passwordLabel",
      "luchikey.shopOrders.claimGuest.passwordPlaceholder",
      "luchikey.shopOrders.claimGuest.submit",
      "luchikey.shopOrders.paymentFee",
      "luchikey.securityNudge.title",
      "luchikey.securityNudge.body",
      "luchikey.securityNudge.cta",
      "luchikey.securityNudge.dismiss",
      "luchikey.accountPage.autoCredit.loadMoreFailed",
      "luchikey.accountErrors.totpCacheUnavailable",
      "luchikey.accountErrors.totpVerifyError",
      "luchikey.accountErrors.identityUnbindLastMethod",
      "luchikey.accountErrors.emailBindingRequired",
      "luchikey.accountErrors.emailDisposableNotAllowed",
      "luchikey.accountErrors.adminEmailCodeLoginDisabled",
      "luchikey.accountErrors.registrationSubnetBlocked",
      "luchikey.accountErrors.registrationSubnetLimit",
      "luchikey.accountErrors.verifyCodeSubnetLimit",
      "luchikey.relayErrors.guestOrderClaimFailed",
      "luchikey.relayErrors.emailNotVerified",
      "luchikey.relayErrors.invoiceFeeOrderPending",
      "luchikey.relayErrors.paymentReviewConflict",
      "luchikey.relayErrors.invalidReturnUrl",
      "luchikey.relayErrors.invalidPaymentType",
      "luchikey.relayErrors.groupTypeMismatch",
      "luchikey.relayErrors.releaseCapabilityPending",
    ];
    for (const lang of ["zh", "zh-TW", "en"] as const) {
      const flat = new Map(strings(EDITION_MESSAGES[lang]));
      for (const key of requiredCycle1Keys) {
        expect(flat.get(key), `${lang}:${key}`).toBeTruthy();
      }
    }
  });

  it("D3: describes automatic large-request compression accurately without falsely claiming gzip", () => {
    for (const lang of ["zh", "zh-TW", "en"] as const) {
      const body = (
        EDITION_MESSAGES[lang].luchikey as Record<string, Record<string, string>>
      ).localRoutingNotice.body;
      expect(body, `${lang} must not claim gzip`).not.toMatch(/gzip/i);
      expect(body, `${lang} must describe automatic compression`).toMatch(
        /自动压缩|自動壓縮|automatically compresses/i,
      );
    }
  });
});

describe("rebrand script", () => {
  // 语言包在运行时改写，源码里写死的字符串由脚本改写：数据目录和品牌名两边必须一样。
  // （带连字符的写法两边不同：源码里是 User-Agent、日志标签，保持 LuchiKey-Switch；
  // 语言包里是德语的复合词，属于界面文案，换成品牌名。）
  it("applies the same rules as the runtime rewrite", () => {
    const script = readFileSync(
      path.resolve(__dirname, "../../luchikey/rebrand.mjs"),
      "utf8",
    );
    expect(script).toContain(
      '[/(?<![\\w])\\.cc-switch(?![-\\w])/g, ".luchikey-switch"]',
    );
    expect(script).toContain('[/CC Switch/g, "LuchiKey"]');
    expect(script).toContain('[/CC-Switch/g, "LuchiKey-Switch"]');
    expect(script).toContain(
      '[/\\bdl\\.ccswitch\\.io\\b/g, "static.luchikey.com/luchikey-switch"]',
    );
  });
});
