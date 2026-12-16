import { describe, expect, it } from "vitest";
import { localizeAgreementTitle } from "@/components/luchikey/login/agreementTitle";

describe("agreementTitle", () => {
  it("keeps zh and zh-TW titles unchanged", () => {
    expect(
      localizeAgreementTitle({ id: "terms", title: "服务条款" }, "zh"),
    ).toBe("服务条款");
    expect(
      localizeAgreementTitle({ id: "privacy", title: "隱私政策" }, "zh-TW"),
    ).toBe("隱私政策");
  });

  it("localizes default Chinese titles or ids under English locale", () => {
    expect(
      localizeAgreementTitle({ id: "terms", title: "服务条款" }, "en"),
    ).toBe("Terms of Service");
    expect(
      localizeAgreementTitle({ id: "privacy", title: "自定义隐私说明" }, "en"),
    ).toBe("Privacy Policy");
    expect(
      localizeAgreementTitle({ id: "custom", title: "Custom EULA" }, "en"),
    ).toBe("Custom EULA");
  });
});
