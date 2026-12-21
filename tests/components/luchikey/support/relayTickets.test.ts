import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

const relayCall = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/relayGateway", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/relayGateway")>()),
  relayCall,
}));

import {
  clearTicketIdempotencyState,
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
