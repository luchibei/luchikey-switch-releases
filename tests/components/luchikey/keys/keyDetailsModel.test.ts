import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import {
  queuePolicyText,
  summarizeIpRules,
} from "@/components/luchikey/keys/keyDetailsModel";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("keyDetailsModel", () => {
  const t = i18n.t.bind(i18n);

  it("describes the queue for no limit, queue off, queue on and unknown policy", () => {
    expect(queuePolicyText(t, 0, { maxWaiting: 5, timeoutSeconds: 10 })).toBe(
      "不额外限制并发，排队不适用",
    );
    expect(queuePolicyText(t, 4, { maxWaiting: 0, timeoutSeconds: 0 })).toBe(
      "超过上限的请求直接返回可重试的错误（没开排队）",
    );
    expect(queuePolicyText(t, 4, { maxWaiting: 10, timeoutSeconds: 30 })).toBe(
      "超过上限的请求最多排队 10 个，等 30 秒还没轮到就返回可重试的错误",
    );
    expect(queuePolicyText(t, 4, undefined, { loading: true })).toBe(
      "正在取排队规则…",
    );
    expect(queuePolicyText(t, 4, undefined, { error: true })).toBe(
      "排队规则暂时没取到",
    );
  });

  it("summarises IP rules with the first three entries", () => {
    expect(
      summarizeIpRules(["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4", "5.5.5.5"]),
    ).toEqual({
      shown: ["1.1.1.1", "2.2.2.2", "3.3.3.3"],
      extra: 2,
    });
  });
});
