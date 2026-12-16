import { describe, expect, it } from "vitest";
import {
  changePasswordProblems,
  codePointCount,
  codeProblem,
  confirmProblem,
  emailProblem,
  newPasswordProblem,
  normalizeEmail,
  usernameProblem,
  utf8ByteCount,
} from "@/components/luchikey/accountPage/profile/accountRules";
import {
  bindEmailBurnsCode,
  bindEmailErrorField,
  isPasswordIncorrect,
} from "@/components/luchikey/accountPage/profile/serverErrors";

/** 后端转来的网关错误 */
const gateway = (reason?: string) => ({
  kind: "invalidRequest",
  reason,
  status: 400,
  message: reason ?? "bad request",
});

describe("counting", () => {
  it("counts characters by code point and size by UTF-8 bytes", () => {
    expect(codePointCount("😀😀")).toBe(2);
    expect(codePointCount("小明")).toBe(2);
    expect(utf8ByteCount("abc")).toBe(3);
    expect(utf8ByteCount("密")).toBe(3);
    expect(utf8ByteCount("😀")).toBe(4);
  });
});

describe("newPasswordProblem", () => {
  it("needs at least 6 characters, counted like the gateway", () => {
    expect(newPasswordProblem("")).toBe("required");
    expect(newPasswordProblem("abcde")).toBe("tooShort");
    expect(newPasswordProblem("abcdef")).toBeNull();
    // emoji 算一个字符（网关的 min=6 按码位数），不是两个
    expect(newPasswordProblem("😀".repeat(5))).toBe("tooShort");
    expect(newPasswordProblem("😀".repeat(6))).toBeNull();
  });

  it("allows at most 72 bytes, which is all bcrypt takes", () => {
    expect(newPasswordProblem("a".repeat(72))).toBeNull();
    expect(newPasswordProblem("a".repeat(73))).toBe("tooLong");
    expect(newPasswordProblem("密".repeat(24))).toBeNull();
    expect(newPasswordProblem("密".repeat(25))).toBe("tooLong");
  });

  it("keeps spaces as part of the password", () => {
    expect(newPasswordProblem("      ")).toBeNull();
    expect(newPasswordProblem(" abcd ")).toBeNull();
  });
});

describe("confirmProblem", () => {
  it("wants the same password typed again", () => {
    expect(confirmProblem("secret-1", "")).toBe("required");
    expect(confirmProblem("secret-1", "secret-2")).toBe("mismatch");
    expect(confirmProblem("secret-1", "secret-1")).toBeNull();
  });
});

describe("changePasswordProblems", () => {
  it("reports every empty field", () => {
    expect(
      changePasswordProblems({ current: "", next: "", confirm: "" }),
    ).toEqual({ current: "required", next: "required", confirm: "required" });
  });

  it("wants a new password that differs from the current one", () => {
    expect(
      changePasswordProblems({
        current: "old-secret",
        next: "old-secret",
        confirm: "old-secret",
      }),
    ).toEqual({ current: null, next: "sameAsCurrent", confirm: null });
  });

  it("passes a complete, valid change", () => {
    expect(
      changePasswordProblems({
        current: "old-secret",
        next: "new-secret",
        confirm: "new-secret",
      }),
    ).toEqual({ current: null, next: null, confirm: null });
    expect(
      changePasswordProblems({
        current: "old-secret",
        next: "new-secret",
        confirm: "new-secrex",
      }).confirm,
    ).toBe("mismatch");
  });
});

describe("emailProblem", () => {
  it("wants something shaped like an email", () => {
    expect(emailProblem("", null)).toBe("required");
    expect(emailProblem("   ", null)).toBe("required");
    expect(emailProblem("user", null)).toBe("invalid");
    expect(emailProblem("user@localhost", null)).toBe("invalid");
    expect(emailProblem("a b@example.com", null)).toBe("invalid");
    expect(emailProblem(`${"a".repeat(250)}@x.io`, null)).toBe("invalid");
    expect(emailProblem(" new@example.com ", null)).toBeNull();
  });

  it("refuses the current address in any case, but not when binding the first one", () => {
    expect(emailProblem("User@Example.com", "user@example.com")).toBe("same");
    expect(emailProblem("other@example.com", "user@example.com")).toBeNull();
    expect(emailProblem("user@example.com", null)).toBeNull();
  });

  it("normalizes like the gateway", () => {
    expect(normalizeEmail("  New@Example.COM ")).toBe("new@example.com");
  });
});

describe("codeProblem", () => {
  it("wants all 6 digits", () => {
    expect(codeProblem("")).toBe("required");
    expect(codeProblem("12345")).toBe("required");
    expect(codeProblem("123456")).toBeNull();
  });
});

describe("usernameProblem", () => {
  it("does not allow an empty name", () => {
    expect(usernameProblem("")).toBe("empty");
    expect(usernameProblem("   ")).toBe("empty");
    expect(usernameProblem("  小明  ")).toBeNull();
  });

  it("stays within the 100 bytes the gateway can store", () => {
    expect(usernameProblem("a".repeat(100))).toBeNull();
    expect(usernameProblem("a".repeat(101))).toBe("tooLong");
    // ent 的 MaxLen 按字节算：33 个汉字 99 个字节可以，34 个 102 个字节不行
    expect(usernameProblem("名".repeat(33))).toBeNull();
    expect(usernameProblem("名".repeat(34))).toBe("tooLong");
    // 两头的空白不存，也不算
    expect(usernameProblem(`  ${"a".repeat(100)}  `)).toBeNull();
  });
});

describe("gateway errors in the account dialogs", () => {
  it("recognizes a wrong current password", () => {
    expect(isPasswordIncorrect(gateway("PASSWORD_INCORRECT"))).toBe(true);
    expect(isPasswordIncorrect(gateway("INVALID_VERIFY_CODE"))).toBe(false);
    expect(isPasswordIncorrect(new Error("PASSWORD_INCORRECT"))).toBe(false);
  });

  it.each([
    ["EMAIL_EXISTS", "email"],
    ["EMAIL_RESERVED", "email"],
    ["EMAIL_BLOCKED", "email"],
    ["EMAIL_SUFFIX_NOT_ALLOWED", "email"],
    ["INVALID_EMAIL", "email"],
    ["INVALID_VERIFY_CODE", "code"],
    ["VERIFY_CODE_MAX_ATTEMPTS", "code"],
    ["VERIFY_CODE_TOO_FREQUENT", "code"],
    ["PASSWORD_INCORRECT", "password"],
    ["PASSWORD_TOO_SHORT", "password"],
    ["EMAIL_NOT_CONFIGURED", "form"],
  ])("shows %s under the %s", (reason, field) => {
    expect(bindEmailErrorField(gateway(reason))).toBe(field);
  });

  it("shows errors without a reason under the form", () => {
    expect(bindEmailErrorField({ kind: "network", message: "offline" })).toBe(
      "form",
    );
    expect(bindEmailErrorField("boom")).toBe("form");
  });

  it("knows which failures used up the code", () => {
    // 网关先核对并用掉验证码，后面再出错时验证码已经作废
    expect(bindEmailBurnsCode(gateway("PASSWORD_INCORRECT"))).toBe(true);
    expect(bindEmailBurnsCode(gateway("EMAIL_EXISTS"))).toBe(true);
    expect(bindEmailBurnsCode(gateway("VERIFY_CODE_MAX_ATTEMPTS"))).toBe(true);
    // 验证码不对、邮箱是保留的：验证码还能用
    expect(bindEmailBurnsCode(gateway("INVALID_VERIFY_CODE"))).toBe(false);
    expect(bindEmailBurnsCode(gateway("EMAIL_RESERVED"))).toBe(false);
    expect(bindEmailBurnsCode({ kind: "network", message: "offline" })).toBe(
      false,
    );
  });
});
