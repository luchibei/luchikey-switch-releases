import { describe, expect, it } from "vitest";
import {
  channelsText,
  codeTail,
  problemSummary,
  safeHttpsUrl,
  usableChannels,
} from "@/components/luchikey/support/contact/contactChannels";
import { channel } from "./contactFixtures";

describe("safeHttpsUrl", () => {
  it("keeps https links only", () => {
    expect(safeHttpsUrl(" https://example.com/join ")).toBe(
      "https://example.com/join",
    );
    expect(safeHttpsUrl("http://example.com")).toBeNull();
    expect(safeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpsUrl("data:image/png;base64,AAAA")).toBeNull();
    expect(safeHttpsUrl("//example.com")).toBeNull();
    expect(safeHttpsUrl("not a url")).toBeNull();
    expect(safeHttpsUrl("")).toBeNull();
    expect(safeHttpsUrl(undefined)).toBeNull();
  });

  it("refuses links that hide the real host behind a user name", () => {
    expect(safeHttpsUrl("https://support@evil.example")).toBeNull();
    expect(safeHttpsUrl("https://a:b@evil.example")).toBeNull();
  });
});

describe("usableChannels", () => {
  it("puts recommended channels first and keeps the owner's order otherwise", () => {
    const list = usableChannels([
      channel({ id: "a", value: "a1" }),
      channel({ id: "b", value: "b1", primary: true }),
      channel({ id: "c", value: "c1" }),
      channel({ id: "d", value: "d1", primary: true }),
    ]);
    expect(list.map((item) => item.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("drops disabled channels and channels with nothing usable", () => {
    const list = usableChannels([
      channel({ id: "off", value: "x", enabled: false }),
      channel({ id: "http", url: "http://example.com" }),
      channel({ id: "js", qrUrl: "javascript:alert(1)" }),
      channel({ id: "link", type: "link", url: "https://example.com" }),
      channel({ id: "qr", qrUrl: "https://example.com/qr.png" }),
    ]);
    expect(list.map((item) => item.id)).toEqual(["link", "qr"]);
    expect(usableChannels(undefined)).toEqual([]);
  });
});

describe("text helpers", () => {
  it("joins the topic and the detail", () => {
    expect(problemSummary(" 登录失败 ", " 网络错误 ")).toBe(
      "登录失败\n网络错误",
    );
    expect(problemSummary("登录失败")).toBe("登录失败");
    expect(problemSummary(undefined, "  ")).toBe("");
  });

  it("writes every channel on its own line with its https link and the hours", () => {
    const text = channelsText(
      [
        channel({ label: "微信", value: "lk-help" }),
        channel({
          label: "QQ 群",
          value: "123456",
          url: "https://example.com/join",
        }),
        channel({ label: "旧链接", url: "http://example.com" }),
      ],
      (item) => (item.value ? `${item.label}：${item.value}` : item.label),
      "服务时间：每天 9-21 点",
    );
    expect(text).toBe(
      [
        "微信：lk-help",
        "QQ 群：123456",
        "  https://example.com/join",
        "旧链接",
        "服务时间：每天 9-21 点",
      ].join("\n"),
    );
  });

  it("keeps only the last four characters of a redeem code", () => {
    expect(codeTail(" ABCD-EFGH-1234 ")).toBe("1234");
    expect(codeTail("XY")).toBe("XY");
  });
});
