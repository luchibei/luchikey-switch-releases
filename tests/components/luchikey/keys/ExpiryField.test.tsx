import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  CreateExpiryField,
  EditExpiryField,
  resolveCreateExpiry,
} from "@/components/luchikey/keys/ExpiryField";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("ExpiryField", () => {
  it("creates with 30 days from the preset", async () => {
    const user = userEvent.setup();
    const onModeChange = vi.fn();
    render(
      <CreateExpiryField
        id="exp"
        mode="never"
        customAt=""
        onModeChange={onModeChange}
        onCustomAtChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "30 天" }));
    expect(onModeChange).toHaveBeenCalledWith("30");
    expect(resolveCreateExpiry("30", "", i18n.t.bind(i18n)).days).toBe(30);
  });

  it("returns exact RFC3339 expiresAt for custom future time instead of rounding to days", () => {
    const now = Date.parse("2026-06-01T10:00:00.000Z");
    const future = new Date(now + 36 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const localInput = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}T${pad(future.getHours())}:${pad(future.getMinutes())}`;
    const result = resolveCreateExpiry(
      "custom",
      localInput,
      i18n.t.bind(i18n),
      now,
    );
    expect(result.error).toBeUndefined();
    expect(result.days).toBeNull();
    expect(result.expiresAt).toMatch(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/,
    );
    expect(result.previewIso).toBe(result.expiresAt);
  });

  it("refuses a custom time in the past", () => {
    const now = Date.parse("2026-06-01T10:00:00.000Z");
    const result = resolveCreateExpiry(
      "custom",
      "2026-05-01T10:00",
      i18n.t.bind(i18n),
      now,
    );
    expect(result.error).toBe("到期时间要晚于现在");
  });

  it("adds +30 days to a future expiry and clears 长期有效", async () => {
    const user = userEvent.setup();
    const onExpiryAtChange = vi.fn();
    const onNeverExpiresChange = vi.fn();
    const futureIso = new Date(Date.now() + 10 * 86_400_000).toISOString();
    render(
      <EditExpiryField
        id="exp"
        neverId="never"
        expiryAt=""
        neverExpires={true}
        currentExpiresAt={futureIso}
        onExpiryAtChange={onExpiryAtChange}
        onNeverExpiresChange={onNeverExpiresChange}
      />,
    );
    await user.click(screen.getByRole("button", { name: "+30 天" }));
    expect(onNeverExpiresChange).toHaveBeenCalledWith(false);
    expect(onExpiryAtChange).toHaveBeenCalledWith(
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
    );
  });
});
