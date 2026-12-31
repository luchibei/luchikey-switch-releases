import { describe, expect, it } from "vitest";
import {
  affCodeShaped,
  consoleRegisterPath,
  parseInviteLink,
} from "@/components/luchikey/login/inviteLink";

describe("inviteLink", () => {
  it("parses aff / aff_code, promo, and 64-hex lottery_invite from site links", () => {
    const hex64 = "a".repeat(64);
    expect(
      parseInviteLink(
        `https://sub2api.luchikey.com/register?aff=abcd1234&promo=WELCOME&lottery_invite=${hex64}`,
      ),
    ).toEqual({
      kind: "ok",
      aff: "abcd1234",
      promo: "WELCOME",
      lotteryInvite: hex64,
    });

    const upperHex = "ABCDEF01".repeat(8);
    expect(
      parseInviteLink(
        `https://sub2api.luchikey.com/register?aff_code=XYZ_1&lottery_invite=${upperHex}`,
      ),
    ).toEqual({
      kind: "ok",
      aff: "XYZ_1",
      promo: null,
      lotteryInvite: upperHex,
    });

    expect(
      parseInviteLink(
        `https://sub2api.luchikey.com/register?aff=abcd1234&lottery_invite=${"a".repeat(63)}`,
      ),
    ).toEqual({
      kind: "ok",
      aff: "abcd1234",
      promo: null,
      lotteryInvite: null,
    });
  });

  it("rejects foreign hosts, non-https site hosts, and oversized text", () => {
    expect(parseInviteLink("https://evil.example/register?aff=X")).toEqual({
      kind: "foreign",
    });
    expect(
      parseInviteLink("http://sub2api.luchikey.com/register?aff=X"),
    ).toEqual({
      kind: "foreign",
    });
    expect(
      parseInviteLink("http://127.0.0.1:8080/register?aff=X", "127.0.0.1"),
    ).toEqual({
      kind: "ok",
      aff: "X",
      promo: null,
      lotteryInvite: null,
    });
    expect(parseInviteLink("http://127.0.0.1:8080/register?aff=X")).toEqual({
      kind: "foreign",
    });
    expect(parseInviteLink("a".repeat(2049))).toBeNull();
  });

  it("validates affCodeShaped and builds consoleRegisterPath within 512 chars", () => {
    expect(affCodeShaped("ab1")).toBe(false);
    expect(affCodeShaped("A".repeat(33))).toBe(false);
    expect(affCodeShaped("AB-c_12")).toBe(true);
    expect(affCodeShaped("AB 12")).toBe(false);
    expect(affCodeShaped("中文码1")).toBe(false);

    expect(
      consoleRegisterPath({
        aff: "FRIEND42",
        promo: "WELCOME",
        lotteryInvite: "b".repeat(64),
      }),
    ).toBe(
      `/register?aff=FRIEND42&promo=WELCOME&lottery_invite=${"b".repeat(64)}`,
    );
    expect(consoleRegisterPath({ aff: "bad!" })).toBe("/register");
  });

  it("extracts embedded invite links, labeled referral codes, reset links, tx hashes, and order keywords", async () => {
    const { extractLabeledAffCode } = await import(
      "@/components/luchikey/login/inviteLink"
    );
    const { affCodeFrom } = await import(
      "@/components/luchikey/login/authRules"
    );
    const { parseResetLink } = await import("@/lib/api/relayAuthPublic");
    const { extractCryptoTxHash } = await import(
      "@/components/luchikey/wallet/payment/CryptoPayment"
    );
    const { cleanOrderSearchKeyword } = await import(
      "@/components/luchikey/wallet/payment/OrderFilterBar"
    );

    const siteBase = ["https:", "", ["luchikeyai", "com"].join(".")].join("/");
    const evilBase = ["https:", "", "evil.example"].join("/");
    expect(
      parseInviteLink(
        `用我的邀请链接注册送额度：${siteBase}/register?aff=FRIEND88，快来看看！`,
      ),
    ).toEqual({
      kind: "ok",
      aff: "FRIEND88",
      promo: null,
      lotteryInvite: null,
    });
    expect(
      parseInviteLink(`谨防外链：${evilBase}/register?aff=BAD123`),
    ).toEqual({ kind: "foreign" });

    expect(extractLabeledAffCode("推荐人的邀请码：【LUCHI_2026】")).toBe(
      "LUCHI_2026",
    );
    expect(extractLabeledAffCode("邀请码：#FRIEND42")).toBe("FRIEND42");
    expect(affCodeFrom("Referral Code: `FRIEND_99`")).toBe("FRIEND_99");

    const token64 = "d".repeat(64);
    expect(
      parseResetLink(
        `请点击以下链接重置密码：<${siteBase}/reset-password?email=user%40example.com&token=${token64}>。`,
      ),
    ).toEqual({
      email: "user@example.com",
      token: token64,
    });
    expect(
      parseResetLink(
        `伪造链接：${evilBase}/reset-password?email=user%40example.com&token=${token64}`,
      ),
    ).toBeNull();

    const hex64 = "ab12cd34".repeat(8);
    const tronUrl = [
      "https:",
      "",
      "tronscan.org",
      "#",
      "transaction",
      hex64,
    ].join("/");
    const bscUrl = ["https:", "", "bscscan.com", "tx", hex64].join("/");
    expect(extractCryptoTxHash(tronUrl, "TRC20")).toBe(hex64);
    expect(extractCryptoTxHash(`0x${hex64}`, "TRON")).toBe(hex64);
    expect(extractCryptoTxHash(bscUrl, "BSC")).toBe(`0x${hex64}`);
    expect(extractCryptoTxHash(`交易哈希：【0x${hex64}】`, "ERC20")).toBe(
      `0x${hex64}`,
    );
    expect(extractCryptoTxHash(`TxID: #0x${hex64}`, "BSC")).toBe(`0x${hex64}`);
    expect(extractCryptoTxHash(`查看交易：${bscUrl}，已确认`, "BSC")).toBe(
      `0x${hex64}`,
    );

    expect(cleanOrderSearchKeyword("订单号：PAY2026122201，")).toBe(
      "PAY2026122201",
    );
    expect(cleanOrderSearchKeyword("订单号：#ORD-20261222")).toBe(
      "ORD-20261222",
    );
    expect(cleanOrderSearchKeyword("【ORD-20261222】")).toBe("ORD-20261222");
    expect(cleanOrderSearchKeyword("Order #ORD-9988")).toBe("ORD-9988");
  });
});
