import { describe, expect, it } from "vitest";
import { EDITION } from "@/config/edition";
import { safeHttpsUrl, safePaymentUrl } from "@/lib/luchikey/safeUrl";

describe("safeHttpsUrl", () => {
  it("keeps https links and rejects everything else", () => {
    expect(safeHttpsUrl(" https://pay.example.com/x ")).toBe(
      "https://pay.example.com/x",
    );
    expect(safeHttpsUrl("http://pay.example.com/x")).toBeNull();
    expect(safeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpsUrl("https://user:pw@pay.example.com")).toBeNull();
    expect(safeHttpsUrl(null)).toBeNull();
  });
});

describe("safePaymentUrl", () => {
  it("accepts https payment pages", () => {
    expect(safePaymentUrl("https://pay.example.com/session/1")).toBe(
      "https://pay.example.com/session/1",
    );
  });

  it("resolves console-relative paths against the console origin", () => {
    expect(safePaymentUrl("/payment/airwallex?order_id=101")).toBe(
      new URL("/payment/airwallex?order_id=101", EDITION.consoleUrl).toString(),
    );
    expect(
      safePaymentUrl(
        "/payment/airwallex?order_id=101",
        "https://sub2api.luchikey.cn",
      ),
    ).toBe("https://sub2api.luchikey.cn/payment/airwallex?order_id=101");
  });

  it("accepts and upgrades/rewrites pay.luchikey.org, go.luchikey.org and pay.luchikeyai.com mirrors (P0-2)", () => {
    expect(safePaymentUrl("http://pay.luchikey.org/checkout/1")).toBe(
      "https://pay.luchikey.org/checkout/1",
    );
    expect(safePaymentUrl("http://go.luchikey.org/checkout/2")).toBe(
      "https://go.luchikey.org/checkout/2",
    );
    expect(safePaymentUrl("http://pay.luchikeyai.com/checkout/4")).toBe(
      "https://pay.luchikeyai.com/checkout/4",
    );
    expect(
      safePaymentUrl(
        "https://pay.luchikeyai.com/checkout/4",
        "https://sub2api.luchikey.cn",
      ),
    ).toBe("https://pay.luchikey.cn/checkout/4");
    expect(
      safePaymentUrl(
        "https://pay.luchikey.org/checkout/1",
        "https://sub2api.luchikey.cn",
      ),
    ).toBe("https://pay.luchikey.cn/checkout/1");
    expect(
      safePaymentUrl(
        "http://go.luchikey.org/checkout/2",
        "https://sub2api.luchi.cc",
      ),
    ).toBe("https://pay.luchi.cc/checkout/2");
    expect(safePaymentUrl("http://evil.luchikey.org/checkout/3")).toBeNull();
  });

  it("treats downgraded, protocol-relative or odd links as absent", () => {
    expect(safePaymentUrl("http://pay.example.com/session/1")).toBeNull();
    expect(safePaymentUrl("//evil.example.com/pay")).toBeNull();
    expect(safePaymentUrl("data:text/html,hi")).toBeNull();
    expect(safePaymentUrl("https://a@evil.example.com")).toBeNull();
    expect(safePaymentUrl("")).toBeNull();
    expect(safePaymentUrl(undefined)).toBeNull();
  });
});
