import { describe, expect, it } from "vitest";
import {
  fieldErrorId,
  fieldErrorsFor,
  invalidProps,
  isValidExpiryDays,
  parseOptionalNumber,
} from "@/components/luchikey/keys/CreateKeyLimitFields";

const t = (key: string) => key;

/** 可复现的伪随机输入（MINSTD，乘积不超出安全整数）：数字、小数点、正负号、指数、空格、字母混着来 */
function samples(count: number): string[] {
  const alphabet = "0123456789.-+e xX,";
  let seed = 20261203;
  const next = () => {
    seed = (seed * 48271) % 2147483647;
    return seed;
  };
  return Array.from({ length: count }, () =>
    Array.from(
      { length: next() % 7 },
      () => alphabet[next() % alphabet.length],
    ).join(""),
  );
}

const EDGES = ["0", "1", "00", "007", "1.0", "0.0", "3650", "3650.0", "3651"];

describe("create-key limit checks", () => {
  it("reads an empty box as no limit and only accepts plain decimals", () => {
    expect(parseOptionalNumber("")).toBeNull();
    expect(parseOptionalNumber("   ")).toBeNull();
    expect(parseOptionalNumber("12")).toBe(12);
    expect(parseOptionalNumber(" 0.5 ")).toBe(0.5);
    for (const raw of ["-1", "1e3", "0x10", "1.", ".5", "1,000", "abc"]) {
      expect(parseOptionalNumber(raw)).toBe("bad");
    }
  });

  it("accepts whole days from 1 to 3650", () => {
    expect(isValidExpiryDays(1)).toBe(true);
    expect(isValidExpiryDays(3650)).toBe(true);
    expect(isValidExpiryDays(0)).toBe(false);
    expect(isValidExpiryDays(3651)).toBe(false);
    expect(isValidExpiryDays(1.5)).toBe(false);
  });

  it("finds every bad field at once and nothing when all are fine", () => {
    expect(fieldErrorsFor(t, { name: "", quota: "-1", expiry: "0" })).toEqual({
      name: "luchikey.keys.needName",
      quota: "luchikey.keys.badQuota",
      expiry: "luchikey.keys.badExpiry",
    });
    expect(
      fieldErrorsFor(t, { name: "我的电脑", quota: "", expiry: "" }),
    ).toEqual({});
    expect(
      fieldErrorsFor(t, { name: "我的电脑", quota: "10", expiry: "30" }),
    ).toEqual({});
  });

  it("never lets a value through that the submit step cannot send", () => {
    // 不变式：框下面没有出错 ⇒ 提交时解析得出「不限」或服务端认的数，提交里收窄类型的 "bad" 分支走不到
    for (const raw of [...samples(400), ...EDGES]) {
      const errors = fieldErrorsFor(t, { name: "n", quota: raw, expiry: raw });
      const parsed = parseOptionalNumber(raw);
      if (errors.quota === undefined) {
        expect(parsed === null || (parsed !== "bad" && parsed >= 0)).toBe(true);
      }
      if (errors.expiry === undefined) {
        expect(
          parsed === null ||
            (parsed !== "bad" &&
              Number.isInteger(parsed) &&
              parsed >= 1 &&
              parsed <= 3650),
        ).toBe(true);
      }
      // 反过来：出错的一定是解析不了或越界的
      if (errors.quota !== undefined) {
        expect(parsed === "bad" || (parsed !== null && parsed < 0)).toBe(true);
      }
    }
  });

  it("links an invalid box to its message and leaves a valid box alone", () => {
    expect(invalidProps("quota", "额度要填 0 或正数")).toEqual({
      "aria-invalid": true,
      "aria-describedby": fieldErrorId("quota"),
    });
    expect(invalidProps("quota", undefined)).toEqual({
      "aria-invalid": undefined,
      "aria-describedby": undefined,
    });
  });
});
