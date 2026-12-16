import { describe, expect, it } from "vitest";
import {
  channelHref,
  channelsText,
  isMailtoHref,
} from "@/components/luchikey/support/contact/contactChannels";
import type { ContactChannel } from "@/lib/api/relayUsage";

function ch(overrides: Partial<ContactChannel>): ContactChannel {
  return {
    id: "1",
    type: "link",
    label: "Support",
    value: "",
    url: "",
    qrUrl: "",
    description: "",
    primary: false,
    enabled: true,
    sortOrder: 0,
    ...overrides,
  };
}

describe("channelHref and mailto", () => {
  it("prefers channel https url over value", () => {
    expect(
      channelHref(
        ch({
          type: "telegram",
          value: "@luchibei",
          url: "https://t.me/custom_link",
        }),
      ),
    ).toBe("https://t.me/custom_link");
  });

  it("converts telegram handles and t.me values to https://t.me/<handle>", () => {
    expect(channelHref(ch({ type: "telegram", value: "@luchibei" }))).toBe(
      "https://t.me/luchibei",
    );
    expect(channelHref(ch({ type: "telegram", value: "luchibei" }))).toBe(
      "https://t.me/luchibei",
    );
    expect(
      channelHref(ch({ type: "telegram", value: "https://t.me/luchibei/" })),
    ).toBe("https://t.me/luchibei");
    expect(channelHref(ch({ type: "telegram", value: "@abc" }))).toBeNull();
  });

  it("builds mailto href for valid email and rejects invalid ones", () => {
    expect(channelHref(ch({ type: "email", value: "help@example.com" }))).toBe(
      "mailto:help@example.com",
    );
    expect(isMailtoHref("mailto:help@example.com")).toBe(true);
    expect(
      channelHref(ch({ type: "email", value: "a@b.co?subject=x" })),
    ).toBeNull();
    expect(channelHref(ch({ type: "wechat", value: "wx123" }))).toBeNull();
  });

  it("channelsText adds t.me line for telegram but no extra line for email", () => {
    const text = channelsText(
      [
        ch({ type: "telegram", label: "TG", value: "@luchibei" }),
        ch({ type: "email", label: "Email", value: "help@example.com" }),
      ],
      (c) => `${c.label}: ${c.value}`,
    );
    expect(text).toBe(
      "TG: @luchibei\n  https://t.me/luchibei\nEmail: help@example.com",
    );
  });
});
