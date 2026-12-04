import { afterEach, describe, expect, it, vi } from "vitest";
import {
  navigateInApp,
  provideAppNavigation,
} from "@/components/luchikey/appNavigation";

// 模块里只记一个导航函数：每个用例结束时注销自己登记的
const cleanups: (() => void)[] = [];

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

describe("appNavigation", () => {
  it("returns false while nothing is registered", () => {
    expect(navigateInApp("lkLottery")).toBe(false);
  });

  it("calls the registered navigator and returns true", () => {
    const navigate = vi.fn();
    cleanups.push(provideAppNavigation(navigate));
    expect(navigateInApp("lkLottery")).toBe(true);
    expect(navigate).toHaveBeenCalledWith("lkLottery");
  });

  it("an old cleanup does not remove a newer navigator", () => {
    const first = vi.fn();
    const second = vi.fn();
    const dropFirst = provideAppNavigation(first);
    cleanups.push(provideAppNavigation(second));
    dropFirst();
    expect(navigateInApp("lkAll")).toBe(true);
    expect(second).toHaveBeenCalledWith("lkAll");
    expect(first).not.toHaveBeenCalled();
  });

  it("the current cleanup unregisters", () => {
    const drop = provideAppNavigation(vi.fn());
    drop();
    expect(navigateInApp("lkAll")).toBe(false);
  });
});
