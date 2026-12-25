import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearAccountSectionIntent,
  requestAccountSection,
  scrollToAccountSection,
  takeAccountSectionIntent,
} from "@/components/luchikey/accountPage/accountSections";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("accountSections", () => {
  it("scrollToAccountSection scrolls and focuses heading when found, returns false otherwise", () => {
    expect(scrollToAccountSection("notify")).toBe(false);

    const heading = document.createElement("h2");
    heading.id = "lk-account-notify";
    heading.tabIndex = -1;
    heading.scrollIntoView = vi.fn();
    document.body.appendChild(heading);

    expect(scrollToAccountSection("notify")).toBe(true);
    expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(document.activeElement).toBe(heading);
  });

  it("expires account section intent after 5 seconds", () => {
    const nowSpy = vi.spyOn(Date, "now");
    nowSpy.mockReturnValueOnce(1000);
    requestAccountSection("records");
    nowSpy.mockReturnValueOnce(2000);
    expect(takeAccountSectionIntent()).toBe("records");

    nowSpy.mockReturnValueOnce(1000);
    requestAccountSection("records");
    nowSpy.mockReturnValueOnce(7000);
    expect(takeAccountSectionIntent()).toBeNull();
    nowSpy.mockRestore();
  });

  it("clears pending account section intent", () => {
    requestAccountSection("security");
    clearAccountSectionIntent();
    expect(takeAccountSectionIntent()).toBeNull();
  });
});
