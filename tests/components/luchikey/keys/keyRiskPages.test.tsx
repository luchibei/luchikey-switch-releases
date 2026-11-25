import { describe, expect, it, vi } from "vitest";
import {
  KEY_RISK_MAX_PAGES,
  KEY_RISK_PAGE_SIZE,
  readKeyRiskPages,
  type KeyRiskNotice,
} from "@/lib/api/relayKeyRisk";

const notice = (id: number): KeyRiskNotice => ({
  id,
  generation: 1,
  rule: "key_ip_spread",
  state: "resolved",
  keyIds: [1],
  keys: [{ id: 1, name: "我的电脑" }],
  firstSeen: null,
  lastSeen: null,
  attempts: 1,
  maxReminders: 3,
  acknowledgedAt: null,
});

/** 和网关一样新的在前：事件号从 from 往下数 count 条 */
const page = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => notice(from - index));

const ids = (notices: readonly KeyRiskNotice[]) =>
  notices.map((item) => item.id);

describe("readKeyRiskPages", () => {
  it("reads only the first page when it is not full", async () => {
    const fetchPage = vi.fn(async () => page(10, 3));
    expect(ids(await readKeyRiskPages(fetchPage))).toEqual([10, 9, 8]);
    expect(fetchPage.mock.calls).toEqual([[0]]);
  });

  it("follows full pages from the last event id and joins them", async () => {
    const fetchPage = vi.fn(async (before: number) =>
      before === 0
        ? page(200, KEY_RISK_PAGE_SIZE)
        : before === 151
          ? page(150, KEY_RISK_PAGE_SIZE)
          : page(100, 2),
    );
    const notices = await readKeyRiskPages(fetchPage);
    expect(fetchPage.mock.calls).toEqual([[0], [151], [101]]);
    expect(ids(notices)).toEqual(
      ids([...page(200, 50), ...page(150, 50), ...page(100, 2)]),
    );
  });

  it("stops after five pages", async () => {
    const fetchPage = vi.fn(async (before: number) =>
      page(before === 0 ? 1000 : before - 1, KEY_RISK_PAGE_SIZE),
    );
    const notices = await readKeyRiskPages(fetchPage);
    expect(fetchPage).toHaveBeenCalledTimes(KEY_RISK_MAX_PAGES);
    expect(notices).toHaveLength(KEY_RISK_MAX_PAGES * KEY_RISK_PAGE_SIZE);
    expect(new Set(ids(notices)).size).toBe(notices.length);
  });

  it("stops when the gateway ignores before and sends the same page again", async () => {
    const fetchPage = vi.fn(async () => page(200, KEY_RISK_PAGE_SIZE));
    const notices = await readKeyRiskPages(fetchPage);
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(ids(notices)).toEqual(ids(page(200, KEY_RISK_PAGE_SIZE)));
  });

  it("fails as a whole when a later page fails", async () => {
    const failure = { kind: "server", status: 503, message: "busy" };
    const fetchPage = vi.fn(async (before: number) => {
      if (before === 0) return page(200, KEY_RISK_PAGE_SIZE);
      throw failure;
    });
    await expect(readKeyRiskPages(fetchPage)).rejects.toBe(failure);
  });
});
