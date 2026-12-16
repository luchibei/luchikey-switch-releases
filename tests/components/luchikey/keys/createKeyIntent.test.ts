import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  requestCreateKey,
  subscribeCreateKeyRequest,
  takeCreateKeyRequest,
} from "@/components/luchikey/keys/createKeyIntent";

beforeEach(() => {
  // 模块里的一次性标志：每个用例从干净的状态开始
  takeCreateKeyRequest();
});

describe("createKeyIntent", () => {
  it("keeps a request until the Key page takes it, once", () => {
    requestCreateKey();
    expect(takeCreateKeyRequest()).toBe(true);
    expect(takeCreateKeyRequest()).toBe(false);
  });

  it("notifies an open Key page right away", () => {
    const listener = vi.fn(() => {
      expect(takeCreateKeyRequest()).toBe(true);
    });
    const unsubscribe = subscribeCreateKeyRequest(listener);
    requestCreateKey();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(takeCreateKeyRequest()).toBe(false);
    unsubscribe();
  });

  it("stops notifying after unsubscribing, and keeps the request for later", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeCreateKeyRequest(listener);
    unsubscribe();
    requestCreateKey();
    expect(listener).not.toHaveBeenCalled();
    expect(takeCreateKeyRequest()).toBe(true);
  });

  it("lets a listener unsubscribe while being notified", () => {
    const second = vi.fn();
    const unsubscribeFirst = subscribeCreateKeyRequest(() => {
      unsubscribeFirst();
    });
    const unsubscribeSecond = subscribeCreateKeyRequest(second);
    requestCreateKey();
    requestCreateKey();
    expect(second).toHaveBeenCalledTimes(2);
    unsubscribeSecond();
  });
});
