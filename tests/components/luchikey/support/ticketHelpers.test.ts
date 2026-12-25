import { beforeAll, describe, expect, it } from "vitest";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { formatDateTime } from "@/lib/luchikey/format";
import { splitLinks } from "@/components/luchikey/support/linkify";
import {
  draftFromFailedRequest,
  draftFromOrder,
} from "@/components/luchikey/support/ticketDraft";
import {
  chosenCategory,
  draftFromPrefill,
  draftProblems,
  isSendShortcut,
  replyProblem,
} from "@/components/luchikey/support/ticketForm";
import {
  relativeTime,
  statusLabel,
  statusTone,
  summaryIsStale,
  ticketBanMessage,
  threadIsStale,
  ticketErrorMessage,
} from "@/components/luchikey/support/ticketText";
import { relayError } from "./ticketFixtures";

const t = i18n.t.bind(i18n);

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("splitLinks", () => {
  it("turns only http(s) links into links and keeps the rest as text", () => {
    expect(splitLinks("截图见 https://img.example.com/a.png，谢谢")).toEqual([
      { kind: "text", text: "截图见 " },
      { kind: "link", url: "https://img.example.com/a.png" },
      { kind: "text", text: "，谢谢" },
    ]);
    expect(splitLinks("HTTP://Example.com/x?a=1&b=2")).toEqual([
      { kind: "link", url: "HTTP://Example.com/x?a=1&b=2" },
    ]);
  });

  it("leaves trailing punctuation and unmatched brackets out of the link", () => {
    expect(splitLinks("see (https://example.com/a_(b)).")).toEqual([
      { kind: "text", text: "see (" },
      { kind: "link", url: "https://example.com/a_(b)" },
      { kind: "text", text: ")." },
    ]);
    expect(splitLinks("见 https://example.com/faq。")).toEqual([
      { kind: "text", text: "见 " },
      { kind: "link", url: "https://example.com/faq" },
      { kind: "text", text: "。" },
    ]);
    expect(
      splitLinks("参考 https://zh.wikipedia.org/wiki/人工智能_(术语)，谢谢"),
    ).toEqual([
      { kind: "text", text: "参考 " },
      { kind: "link", url: "https://zh.wikipedia.org/wiki/人工智能_(术语)" },
      { kind: "text", text: "，谢谢" },
    ]);
  });

  it("never treats other schemes or markup or credential URLs as links", () => {
    const text =
      'javascript:alert(1) <a href="x">x</a> ftp://a.b https:// https://user:pass@example.com';
    expect(splitLinks(text)).toEqual([{ kind: "text", text }]);
    expect(splitLinks("")).toEqual([]);
  });
});

describe("ticketErrorMessage", () => {
  it("maps ticket reasons to plain words, with the limits", () => {
    expect(
      ticketErrorMessage(
        t,
        relayError("SUPPORT_TICKET_TITLE_TOO_LONG", "invalidRequest", 400),
      ),
    ).toBe("标题最多 100 字");
    expect(
      ticketErrorMessage(t, relayError("SUPPORT_TICKET_TOO_MANY_OPEN"), {
        maxOpen: 3,
      }),
    ).toBe("未关闭的工单已达上限（最多 3 张），请先关闭已经解决的工单");
    expect(
      ticketErrorMessage(t, relayError("SUPPORT_TICKET_TOO_MANY_OPEN")),
    ).toBe("未关闭的工单已达上限，请先关闭已经解决的工单");
    expect(
      ticketErrorMessage(t, {
        ...relayError("SUPPORT_TICKET_TOO_FAST", "rateLimited", 429),
        retryAfter: 30,
      }),
    ).toBe("发得太快了，请 30 秒 后再发");
    // metadata 回退：冷启动缺少 maxOpen 或 429 仅在 metadata 中带 retry_after
    expect(
      ticketErrorMessage(t, {
        ...relayError("SUPPORT_TICKET_TOO_MANY_OPEN"),
        metadata: { max: "4" },
      }),
    ).toBe("未关闭的工单已达上限（最多 4 张），请先关闭已经解决的工单");
    expect(
      ticketErrorMessage(t, {
        ...relayError("SUPPORT_TICKET_TOO_FAST", "rateLimited", 429),
        metadata: { retry_after: "45" },
      }),
    ).toBe("发得太快了，请 45 秒 后再发");
    expect(ticketErrorMessage(t, relayError("SUPPORT_TICKET_CLOSED"))).toBe(
      "这张工单已关闭，重新打开后才能回复",
    );
    expect(
      ticketErrorMessage(
        t,
        relayError("SUPPORT_TICKET_DISABLED", "forbidden", 403),
      ),
    ).toBe("工单暂未开放");
  });

  it("falls back to the general message for other errors", () => {
    expect(ticketErrorMessage(t, relayError("SOMETHING_NEW"))).toBe(
      "操作冲突，请刷新后再试",
    );
    expect(ticketErrorMessage(t, { kind: "network", message: "offline" })).toBe(
      "连不上 LuchiKey，请检查网络或代理设置",
    );
  });

  it("maps the 5 ban/threshold/pending error codes and dynamic max metadata", () => {
    expect(
      ticketErrorMessage(
        t,
        relayError("SUPPORT_TICKET_BANNED", "forbidden", 403),
      ),
    ).toBe("你的工单提交权限已被停用，如有问题请通过其他渠道联系客服");

    const until = "2026-12-26T12:00:00Z";
    expect(
      ticketErrorMessage(
        t,
        {
          ...relayError("SUPPORT_TICKET_TEMP_BANNED", "forbidden", 403),
          metadata: { temp_banned_until: until },
        },
        { locale: "zh" },
      ),
    ).toBe(
      `你已被临时禁止提交工单，将于 ${formatDateTime(until, "zh")} 自动恢复`,
    );
    expect(
      ticketErrorMessage(
        t,
        relayError("SUPPORT_TICKET_TEMP_BANNED", "forbidden", 403),
      ),
    ).toBe("你已被临时禁止提交工单，请稍后再试");

    expect(
      ticketErrorMessage(t, {
        ...relayError("SUPPORT_TICKET_ACCOUNT_TOO_NEW", "forbidden", 403),
        metadata: { min_account_age_days: "7" },
      }),
    ).toBe("账号注册满 7 天后才能提交工单");
    expect(
      ticketErrorMessage(
        t,
        relayError("SUPPORT_TICKET_ACCOUNT_TOO_NEW", "forbidden", 403),
      ),
    ).toBe("账号注册时间未达到提交工单的要求");

    expect(
      ticketErrorMessage(
        t,
        {
          ...relayError("SUPPORT_TICKET_RECHARGE_TOO_LOW", "forbidden", 403),
          metadata: { min_total_recharge: "10", total_recharged: "2.5" },
        },
        { locale: "zh" },
      ),
    ).toBe("累计充值满 $10.00 后才能提交工单（当前 $2.50）");
    expect(
      ticketErrorMessage(
        t,
        relayError("SUPPORT_TICKET_RECHARGE_TOO_LOW", "forbidden", 403),
      ),
    ).toBe("累计充值未达到提交工单的要求");

    expect(
      ticketErrorMessage(t, {
        ...relayError("SUPPORT_TICKET_TOO_MANY_PENDING", "rateLimited", 429),
        metadata: { max: "3" },
      }),
    ).toBe("你已连续发送 3 条消息，请等待客服回复后再补充");
    expect(
      ticketErrorMessage(
        t,
        relayError("SUPPORT_TICKET_TOO_MANY_PENDING", "rateLimited", 429),
      ),
    ).toBe("你已连续发送多条消息，请等待客服回复后再补充");

    expect(
      ticketErrorMessage(t, {
        ...relayError("SUPPORT_TICKET_BODY_TOO_LONG", "invalidRequest", 400),
        metadata: { max: "10000" },
      }),
    ).toBe("内容最多 10000 字");

    expect(ticketBanMessage(t, { kind: "permanent" }, "zh")).toContain(
      "权限已被停用",
    );
    expect(ticketBanMessage(t, { kind: "temporary", until }, "zh")).toContain(
      formatDateTime(until, "zh"),
    );
    expect(
      ticketBanMessage(t, { kind: "temporary", until: "bad-date" }, "zh"),
    ).toBe("你已被临时禁止提交工单，恢复后可继续提交、回复或重新打开。");
  });

  it("tells which errors make the thread or the summary stale", () => {
    expect(threadIsStale(relayError("SUPPORT_TICKET_CLOSED"))).toBe(true);
    expect(threadIsStale(relayError("SUPPORT_TICKET_TOO_FAST"))).toBe(false);
    expect(summaryIsStale(relayError("SUPPORT_TICKET_CATEGORY_INVALID"))).toBe(
      true,
    );
    expect(summaryIsStale(relayError("SUPPORT_TICKET_BANNED"))).toBe(true);
    expect(summaryIsStale(relayError("SUPPORT_TICKET_TEMP_BANNED"))).toBe(true);
    expect(summaryIsStale(new Error("x"))).toBe(false);
  });
});

describe("status and time", () => {
  it("labels known statuses and shows new ones as they are", () => {
    expect(statusLabel(t, "replied")).toBe("已回复");
    expect(statusTone("replied")).toBe("ok");
    expect(statusLabel(t, "archived")).toBe("archived");
    expect(statusTone("archived")).toBe("off");
  });

  it("says how long ago, then falls back to the date", () => {
    const now = Date.parse("2026-11-25T12:00:00Z");
    expect(relativeTime(t, "2026-11-25T11:59:30Z", "zh", now)).toBe("刚刚");
    // 本机时钟慢：也是「刚刚」
    expect(relativeTime(t, "2026-11-25T12:03:00Z", "zh", now)).toBe("刚刚");
    expect(relativeTime(t, "2026-11-25T11:55:00Z", "en", now)).toBe(
      "5 minutes ago",
    );
    expect(relativeTime(t, "2026-11-25T09:00:00Z", "en", now)).toBe(
      "3 hours ago",
    );
    expect(relativeTime(t, "2026-11-23T12:00:00Z", "en", now)).toBe(
      "2 days ago",
    );
    expect(relativeTime(t, "2026-11-01T12:00:00Z", "en", now)).toBe(
      formatDateTime("2026-11-01T12:00:00Z", "en"),
    );
    expect(relativeTime(t, "not a date", "en", now)).toBe("not a date");
  });
});

describe("ticket form", () => {
  it("asks for a category only when the gateway has categories", () => {
    expect(
      draftProblems({ category: "", title: "  ", body: "内容" }, [
        "账户与充值",
      ]),
    ).toEqual({ category: "required", title: "required" });
    expect(
      draftProblems({ category: "", title: "标题", body: "内容" }, []),
    ).toEqual({});
  });

  it("counts length in code points, like the gateway", () => {
    expect(
      draftProblems(
        { category: "", title: "😀".repeat(100), body: "内容" },
        [],
      ),
    ).toEqual({});
    expect(
      draftProblems(
        { category: "", title: "😀".repeat(101), body: "内容" },
        [],
      ),
    ).toEqual({ title: "tooLong" });
    expect(replyProblem("   ")).toBe("required");
    expect(replyProblem("x".repeat(5001))).toBe("tooLong");
    expect(replyProblem("好的")).toBeUndefined();
  });

  it("preselects the wanted category in the gateway's spelling", () => {
    const categories = ["账户与充值", "API 使用问题"];
    const prefilled = draftFromPrefill({
      title: "t",
      body: "b",
      category: "api 使用问题",
    });
    expect(chosenCategory(prefilled, categories)).toBe("API 使用问题");
    expect(
      chosenCategory({ ...prefilled, category: "账户与充值" }, categories),
    ).toBe("账户与充值");
    expect(chosenCategory({ category: null, wanted: "其他" }, categories)).toBe(
      "",
    );
  });

  it("sends with Ctrl or ⌘ + Enter, but not while an IME is composing", () => {
    const key = (init: {
      ctrlKey?: boolean;
      metaKey?: boolean;
      isComposing?: boolean;
      key?: string;
    }) => ({
      key: init.key ?? "Enter",
      ctrlKey: init.ctrlKey ?? false,
      metaKey: init.metaKey ?? false,
      nativeEvent: { isComposing: init.isComposing ?? false },
    });
    expect(isSendShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isSendShortcut(key({ metaKey: true }))).toBe(true);
    expect(isSendShortcut(key({}))).toBe(false);
    expect(isSendShortcut(key({ ctrlKey: true, key: "a" }))).toBe(false);
    expect(isSendShortcut(key({ ctrlKey: true, isComposing: true }))).toBe(
      false,
    );
  });
});

describe("prefill texts", () => {
  it("fills a failed-request ticket with the texts ticketDraft asks for", () => {
    const draft = draftFromFailedRequest(t, {
      model: "gpt-5",
      statusCode: 502,
      requestId: "req-1",
      keyName: "我的电脑",
      endpoint: "/v1/responses",
      createdAt: "2026-11-24T10:00:00Z",
      message: "upstream error",
    });
    expect(draft.title).toBe("请求异常排查：gpt-5（502）");
    expect(draft.body).toContain("请求 ID: req-1");
    expect(draft.body).toContain("错误信息: upstream error");
    expect(draft.body.endsWith("请补充：你在做什么、期望的结果是什么")).toBe(
      true,
    );
    expect(draft.category).toBe("API 使用问题");

    // 无模型名时回退到 endpoint 路径，两者都空才回退「—」
    const noModel = draftFromFailedRequest(t, {
      model: "   ",
      statusCode: 400,
      requestId: "req-2",
      keyName: "",
      endpoint: " /v1/models ",
      createdAt: "2026-11-24T10:00:00Z",
      message: "bad request",
    });
    expect(noModel.title).toBe("请求异常排查：/v1/models（400）");
    expect(noModel.body).toContain("模型: /v1/models");

    const noModelOrEndpoint = draftFromFailedRequest(t, {
      model: "",
      statusCode: 500,
      requestId: "",
      keyName: "",
      endpoint: "",
      createdAt: "2026-11-24T10:00:00Z",
      message: "",
    });
    expect(noModelOrEndpoint.title).toBe("请求异常排查：—（500）");
  });

  it("fills an order ticket of the kind it is given", () => {
    const order = {
      id: 12,
      outTradeNo: "LK20261124001",
      amount: 10,
      payAmount: 70,
      currency: "CNY",
      paymentType: "alipay",
      status: "COMPLETED",
      createdAt: "2026-11-24T10:00:00Z",
    };
    const payment = { method: "支付宝", amount: "¥70.00" };
    const invoice = draftFromOrder(t, order, "invoice", payment);
    expect(invoice.title).toBe("订单 LK20261124001 开票 / 售后");
    expect(invoice.body).toContain("实付: ¥70.00");
    expect(
      invoice.body.endsWith("请填写开票抬头、税号，或者要咨询的问题："),
    ).toBe(true);
    expect(invoice.category).toBe("账户与充值");
    const problem = draftFromOrder(
      t,
      { ...order, status: "EXPIRED" },
      "problem",
      payment,
    );
    expect(problem.title).toBe("订单 LK20261124001 问题反馈");
    expect(problem.body.endsWith("请描述遇到的问题：")).toBe(true);
    // 开哪种只看传进来的（订单列表按钮上写的那种），不再自己看状态：
    // 付了还在入账的是「问题反馈」，正文照样写上真实状态
    const crediting = draftFromOrder(
      t,
      { ...order, status: "RECHARGING" },
      "problem",
      payment,
    );
    expect(crediting.title).toBe("订单 LK20261124001 问题反馈");
    expect(crediting.body).toContain("订单状态: RECHARGING");
    expect(crediting.body.endsWith("请描述遇到的问题：")).toBe(true);
  });
});

describe("isSendShortcut", () => {
  it("accepts Ctrl/Meta+Enter outside IME composition and ignores keyCode 229", () => {
    expect(
      isSendShortcut({
        key: "Enter",
        ctrlKey: true,
        metaKey: false,
        nativeEvent: { isComposing: false, keyCode: 13 },
      }),
    ).toBe(true);
    expect(
      isSendShortcut({
        key: "Enter",
        ctrlKey: false,
        metaKey: true,
        nativeEvent: { isComposing: true, keyCode: 13 },
      }),
    ).toBe(false);
    expect(
      isSendShortcut({
        key: "Enter",
        ctrlKey: true,
        metaKey: false,
        nativeEvent: { isComposing: false, keyCode: 229 },
      }),
    ).toBe(false);
  });
});
