import { describe, expect, it } from "vitest";
import {
  OTPAUTH_ISSUER,
  brandedOtpauthUrl,
  formatCountdown,
  groupSecret,
  otpauthAccount,
  recoveryCodesFileText,
} from "@/components/luchikey/accountPage/twoFactor/otpauth";

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const EMAIL = "user@example.com";
/** 网关（pquerna/otp 默认参数）回的地址 */
const GATEWAY = `otpauth://totp/Sub2API:${EMAIL}?algorithm=SHA1&digits=6&issuer=Sub2API&period=30&secret=${SECRET}`;

/** 认证器读 otpauth 地址的方式：标签按 URI 解码，参数按查询串 */
function read(url: string) {
  const match = /^otpauth:\/\/totp\/([^?]*)\?(.*)$/.exec(url);
  if (!match) throw new Error(`not a TOTP URI: ${url}`);
  return {
    label: decodeURIComponent(match[1]),
    params: new URLSearchParams(match[2]),
  };
}

describe("brandedOtpauthUrl", () => {
  it("names LuchiKey instead of the upstream product and keeps what the codes depend on", () => {
    const url = brandedOtpauthUrl(GATEWAY, EMAIL);
    expect(url).not.toMatch(/sub2api/i);

    const { label, params } = read(url);
    expect(OTPAUTH_ISSUER).toBe("LuchiKey");
    expect(label).toBe(`LuchiKey:${EMAIL}`);
    expect(params.get("issuer")).toBe("LuchiKey");
    expect(params.get("secret")).toBe(SECRET);
    expect(params.get("algorithm")).toBe("SHA1");
    expect(params.get("digits")).toBe("6");
    expect(params.get("period")).toBe("30");
  });

  it("keeps the @ of the email readable for older authenticators", () => {
    expect(brandedOtpauthUrl(GATEWAY, EMAIL)).toContain(
      `otpauth://totp/LuchiKey:${EMAIL}?`,
    );
  });

  it("copies non-default parameters exactly", () => {
    const gateway = `otpauth://totp/Sub2API:${EMAIL}?secret=${SECRET}&issuer=Sub2API&algorithm=SHA256&digits=8&period=60`;
    const { params } = read(brandedOtpauthUrl(gateway, EMAIL));
    expect(params.get("algorithm")).toBe("SHA256");
    expect(params.get("digits")).toBe("8");
    expect(params.get("period")).toBe("60");
  });

  it("leaves out what the gateway did not send and drops anything extra", () => {
    const gateway = `otpauth://totp/Sub2API:${EMAIL}?secret=${SECRET}&image=https%3A%2F%2Fexample.com%2Flogo.png`;
    const { params } = read(brandedOtpauthUrl(gateway, EMAIL));
    expect(Array.from(params.keys())).toEqual(["secret", "issuer"]);
  });

  it("encodes the account so that it reads back exactly", () => {
    const account = "first last+tag@example.com";
    const url = brandedOtpauthUrl(GATEWAY, account);
    // `+` 要编码：有的认证器按查询串的规矩把它当空格
    expect(url).toContain("LuchiKey:first%20last%2Btag@example.com?");
    expect(read(url).label).toBe(`LuchiKey:${account}`);
  });

  it("takes the account from the gateway's label when no email is known", () => {
    expect(read(brandedOtpauthUrl(GATEWAY, "  ")).label).toBe(
      `LuchiKey:${EMAIL}`,
    );
    const encoded = `otpauth://totp/Sub2API%3Auser%40example.com?secret=${SECRET}`;
    expect(read(brandedOtpauthUrl(encoded, "")).label).toBe(
      `LuchiKey:${EMAIL}`,
    );
  });

  it("returns the gateway's URI unchanged when it cannot be read", () => {
    for (const odd of [
      "",
      "not a uri",
      `https://example.com/?secret=${SECRET}`,
      `otpauth://hotp/Sub2API:${EMAIL}?secret=${SECRET}&counter=1`,
      `otpauth://totp/Sub2API:${EMAIL}?issuer=Sub2API`,
      `otpauth://totp/Sub2API:${EMAIL}`,
    ]) {
      expect(brandedOtpauthUrl(odd, EMAIL)).toBe(odd);
    }
  });
});

describe("otpauthAccount", () => {
  it("prefers the user's email", () => {
    expect(otpauthAccount(GATEWAY, " me@example.org ")).toBe("me@example.org");
  });

  it("falls back to the part of the label after the issuer", () => {
    expect(otpauthAccount(GATEWAY, "")).toBe(EMAIL);
    expect(otpauthAccount(`otpauth://totp/${EMAIL}?secret=X`, "")).toBe(EMAIL);
    expect(otpauthAccount("otpauth://totp/%E0%A4%A?secret=X", "")).toBe(
      "%E0%A4%A",
    );
  });

  it("is empty when there is nothing to read", () => {
    expect(otpauthAccount("garbage", "")).toBe("");
  });
});

describe("groupSecret", () => {
  it("groups the key in fours", () => {
    expect(groupSecret(SECRET)).toBe("JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP");
    expect(groupSecret("ABCDEF")).toBe("ABCD EF");
    expect(groupSecret(" AB CD EF ")).toBe("ABCD EF");
    expect(groupSecret("")).toBe("");
  });
});

describe("formatCountdown", () => {
  it("shows minutes and two-digit seconds", () => {
    expect(formatCountdown(300)).toBe("5:00");
    expect(formatCountdown(299)).toBe("4:59");
    expect(formatCountdown(61)).toBe("1:01");
    expect(formatCountdown(9)).toBe("0:09");
  });

  it("rounds a part of a second up and stops at zero", () => {
    expect(formatCountdown(0.2)).toBe("0:01");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-5)).toBe("0:00");
  });
});

describe("recoveryCodesFileText", () => {
  it("writes the header lines, a blank line, then one code per line", () => {
    const text = recoveryCodesFileText(
      {
        header: "LuchiKey 两步验证恢复码（每个只能用一次）",
        account: `账户：${EMAIL}`,
        created: "生成时间：2026/11/25 10:00",
      },
      ["ABCD-EFGH", "JKLM-NPQR"],
    );
    expect(text).toBe(
      [
        "LuchiKey 两步验证恢复码（每个只能用一次）",
        `账户：${EMAIL}`,
        "生成时间：2026/11/25 10:00",
        "",
        "ABCD-EFGH",
        "JKLM-NPQR",
        "",
      ].join("\n"),
    );
  });
});
