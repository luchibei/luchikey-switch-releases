import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

const relayCall = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/relayGateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayGateway")>()),
  relayCall,
}));

import {
  clearTicketIdempotencyState,
  effectiveTicketBodyMax,
  getActiveTicketBan,
  ticketsApi,
} from "@/lib/api/relayTickets";

const RAW_DETAIL = {
  ticket: {
    id: 7,
    category: "billing",
    title: "测试工单",
    status: "pending",
    message_count: 2,
    last_message_at: "2026-12-20T00:00:00Z",
    last_message_role: "user",
    user_unread: false,
    created_at: "2026-12-20T00:00:00Z",
  },
  messages: [
    {
      id: 1,
      author_role: "user",
      body: "好的",
      created_at: "2026-12-20T00:00:00Z",
    },
  ],
};

beforeEach(() => {
  clearTicketIdempotencyState();
  relayCall.mockReset();
});

afterEach(() => {
  clearTicketIdempotencyState();
  vi.restoreAllMocks();
});

describe("ticketsApi.reply idempotency", () => {
  it("passes UUID idempotencyKey and reuses it on transient retry without calling tickets.get", async () => {
    const k1 = "11111111-1111-4111-8111-111111111111";
    const k2 = "22222222-2222-4222-8222-222222222222";
    const uuidSpy = vi
      .spyOn(crypto, "randomUUID")
      .mockReturnValueOnce(k1)
      .mockReturnValueOnce(k2);

    relayCall
      .mockRejectedValueOnce({ kind: "timeout", message: "timeout" })
      .mockImplementationOnce((_endpoint: string, schema: z.ZodType) =>
        Promise.resolve(schema.parse(RAW_DETAIL)),
      )
      .mockImplementationOnce((_endpoint: string, schema: z.ZodType) =>
        Promise.resolve(schema.parse(RAW_DETAIL)),
      );

    await expect(ticketsApi.reply(7, "好的")).rejects.toMatchObject({
      kind: "timeout",
    });
    const retried = await ticketsApi.reply(7, "好的");
    expect(retried.ticket.id).toBe(7);

    // 不再通过 tickets.get 做脆弱的 15s 文本匹配，而是沿用同一个 Idempotency-Key 重试
    expect(relayCall).toHaveBeenCalledTimes(2);
    expect(relayCall).toHaveBeenNthCalledWith(
      1,
      "tickets.reply",
      expect.anything(),
      { path: { id: "7" }, body: { body: "好的" }, idempotencyKey: k1 },
    );
    expect(relayCall).toHaveBeenNthCalledWith(
      2,
      "tickets.reply",
      expect.anything(),
      { path: { id: "7" }, body: { body: "好的" }, idempotencyKey: k1 },
    );

    // 成功后再次发送相同短文案「好的」会分配新的 UUID，不会被误吞
    await ticketsApi.reply(7, "好的");
    expect(relayCall).toHaveBeenNthCalledWith(
      3,
      "tickets.reply",
      expect.anything(),
      { path: { id: "7" }, body: { body: "好的" }, idempotencyKey: k2 },
    );
    uuidSpy.mockRestore();
  });

  it("clears unsettled reply keys on clearTicketIdempotencyState", async () => {
    const k1 = "11111111-1111-4111-8111-111111111111";
    const k2 = "22222222-2222-4222-8222-222222222222";
    vi.spyOn(crypto, "randomUUID")
      .mockReturnValueOnce(k1)
      .mockReturnValueOnce(k2);

    relayCall
      .mockRejectedValueOnce({ kind: "network", message: "offline" })
      .mockImplementationOnce((_endpoint: string, schema: z.ZodType) =>
        Promise.resolve(schema.parse(RAW_DETAIL)),
      );

    await expect(ticketsApi.reply(7, "收到")).rejects.toMatchObject({
      kind: "network",
    });
    clearTicketIdempotencyState();
    await ticketsApi.reply(7, "收到");

    expect(relayCall).toHaveBeenNthCalledWith(
      2,
      "tickets.reply",
      expect.anything(),
      { path: { id: "7" }, body: { body: "收到" }, idempotencyKey: k2 },
    );
  });
});

describe("ticketsApi attachment & summary schema parsing", () => {
  it("parses message attachments and keeps optional fields clean", async () => {
    relayCall.mockImplementationOnce((_endpoint: string, schema: z.ZodType) =>
      Promise.resolve(
        schema.parse({
          ticket: RAW_DETAIL.ticket,
          messages: [
            {
              id: 1,
              author_role: "admin",
              body: "请看截图",
              created_at: "2026-12-20T01:00:00Z",
              attachments: [
                {
                  id: 42,
                  ticket_id: 7,
                  message_id: 1,
                  file_name: "error.png",
                  content_type: "image/png",
                  size_bytes: 1536,
                  url: "/api/v1/support-tickets/attachments/42",
                  created_at: "2026-12-20T00:59:00Z",
                },
                {
                  id: 43,
                  file_name: "note.webp",
                  content_type: "image/webp",
                  size_bytes: 2048,
                  url: "/api/v1/support-tickets/attachments/43",
                },
              ],
            },
            {
              id: 2,
              author_role: "user",
              body: "无附件",
              created_at: "2026-12-20T02:00:00Z",
              attachments: null,
            },
          ],
        }),
      ),
    );

    const detail = await ticketsApi.get(7);
    expect(detail.messages[0].attachments).toEqual([
      {
        id: 42,
        ticketId: 7,
        messageId: 1,
        fileName: "error.png",
        contentType: "image/png",
        sizeBytes: 1536,
        url: "/api/v1/support-tickets/attachments/42",
        createdAt: "2026-12-20T00:59:00Z",
      },
      {
        id: 43,
        fileName: "note.webp",
        contentType: "image/webp",
        sizeBytes: 2048,
        url: "/api/v1/support-tickets/attachments/43",
      },
    ]);
    expect(detail.messages[1].attachments).toBeUndefined();
  });

  it("parses banned, temp_banned_until, max_message_chars and attachment limits on summary", async () => {
    relayCall.mockImplementationOnce((_endpoint: string, schema: z.ZodType) =>
      Promise.resolve(
        schema.parse({
          unread_count: 1,
          open_count: 2,
          max_open: 5,
          categories: ["API 使用问题"],
          notice: "须知",
          banned: true,
          temp_banned_until: "2026-12-26T12:00:00Z",
          max_message_chars: 10000,
          attachment_max_bytes: 5 * 1024 * 1024,
          attachment_max_per_message: 4,
        }),
      ),
    );

    const sum = await ticketsApi.summary();
    expect(sum).toMatchObject({
      banned: true,
      tempBannedUntil: "2026-12-26T12:00:00Z",
      maxMessageChars: 10000,
      attachmentMaxBytes: 5 * 1024 * 1024,
      attachmentMaxPerMessage: 4,
    });
  });

  it("omits non-positive summary limits and resolves ban/max helpers", () => {
    const now = Date.parse("2026-12-25T10:00:00Z");
    expect(getActiveTicketBan(undefined, now)).toBeNull();
    expect(getActiveTicketBan({ banned: true }, now)).toEqual({
      kind: "permanent",
    });
    expect(
      getActiveTicketBan(
        { banned: false, tempBannedUntil: "2026-12-26T10:00:00Z" },
        now,
      ),
    ).toEqual({ kind: "temporary", until: "2026-12-26T10:00:00Z" });
    expect(
      getActiveTicketBan(
        { banned: false, tempBannedUntil: "2026-12-24T10:00:00Z" },
        now,
      ),
    ).toBeNull();
    expect(
      getActiveTicketBan({ banned: false, tempBannedUntil: "not-a-date" }, now),
    ).toBeNull();
    expect(effectiveTicketBodyMax(undefined)).toBe(5000);
    expect(effectiveTicketBodyMax({ maxMessageChars: 0 })).toBe(5000);
    expect(effectiveTicketBodyMax({ maxMessageChars: 10000 })).toBe(10000);
  });
});
