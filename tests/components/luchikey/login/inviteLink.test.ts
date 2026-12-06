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
});
