import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { CaptchaImage } from "@/components/luchikey/login/CaptchaImage";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("CaptchaImage", () => {
  it("sets aria-busy and announces loading status while refreshing an existing image", () => {
    const { rerender } = render(
      <CaptchaImage
        imageDataUrl="data:image/png;base64,AAAA"
        loading={false}
        failed={false}
        onRefresh={vi.fn()}
      />,
    );
    const btn = screen.getByRole("button");
    expect(btn).not.toHaveAttribute("aria-busy");
    expect(screen.queryByRole("status")).toBeNull();

    rerender(
      <CaptchaImage
        imageDataUrl="data:image/png;base64,AAAA"
        loading
        failed={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(btn).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toBeInTheDocument();
  });
});
