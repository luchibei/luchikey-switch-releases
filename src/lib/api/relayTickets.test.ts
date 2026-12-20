import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { clearTicketIdempotencyState, ticketsApi } from "./relayTickets";

function rawTicket(id: number, title: string, category = "billing") {
  const nowIso = new Date().toISOString();
  return {
    id,
    category,
    title,
    status: "pending",
    message_count: 1,
    last_message_at: nowIso,
    last_message_role: "user",
    user_unread: false,
    created_at: nowIso,
    closed_at: null,
    closed_by_role: null,
  };
}

function rawDetail(id: number, title: string, body: string, msgId = 100) {
  const nowIso = new Date().toISOString();
  return {
    ticket: rawTicket(id, title),
    messages: [
      {
        id: msgId,
        author_role: "user",
        body,
        created_at: nowIso,
      },
    ],
  };
}

beforeEach(() => {
  invoke.mockReset();
  clearTicketIdempotencyState();
});

describe("ticketsApi idempotency & deduplication", () => {
  it("deduplicates concurrent in-flight create calls with identical payload", async () => {
    let resolveCreate!: (value: unknown) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );

    const p1 = ticketsApi.create({
      category: "billing",
      title: "Need invoice",
      body: "Order #123",
    });
    const p2 = ticketsApi.create({
      category: "billing",
      title: "Need invoice",
      body: "Order #123",
    });

    expect(invoke).toHaveBeenCalledTimes(1);
    resolveCreate(rawDetail(55, "Need invoice", "Order #123"));

    const [d1, d2] = await Promise.all([p1, p2]);
    expect(d1.ticket.id).toBe(55);
    expect(d2.ticket.id).toBe(55);
  });

  it("reuses the same Idempotency-Key across unsettled create retries and rotates on settled refusal", async () => {
    // 1st attempt: server may have saved it, but client got timeout
    invoke.mockRejectedValueOnce({ kind: "timeout", message: "timed out" });

    await expect(
      ticketsApi.create({
        category: "billing",
        title: "Lost response",
        body: "Body text",
      }),
    ).rejects.toMatchObject({ kind: "timeout" });

    const firstKey = (
      invoke.mock.calls[0]?.[1] as { args?: { idempotencyKey?: string } }
    )?.args?.idempotencyKey;
    expect(firstKey).toBeTruthy();

    // 2nd attempt: reuses the exact same server-side Idempotency-Key
    invoke.mockResolvedValueOnce(rawDetail(88, "Lost response", "Body text"));

    const recovered = await ticketsApi.create({
      category: "billing",
      title: "Lost response",
      body: "Body text",
    });

    expect(recovered.ticket.id).toBe(88);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      "relay_call",
      expect.objectContaining({
        endpoint: "tickets.create",
        args: expect.objectContaining({ idempotencyKey: firstKey }),
      }),
    );

    // Settled business refusal rotates to a fresh Idempotency-Key on the next attempt
    invoke.mockRejectedValueOnce({
      kind: "invalidRequest",
      status: 400,
      message: "bad request",
    });
    await expect(
      ticketsApi.create({
        category: "billing",
        title: "Settled failure",
        body: "Body text",
      }),
    ).rejects.toMatchObject({ kind: "invalidRequest" });

    const rejectedKey = (
      invoke.mock.calls[2]?.[1] as { args?: { idempotencyKey?: string } }
    )?.args?.idempotencyKey;
    expect(rejectedKey).toBeTruthy();

    invoke.mockResolvedValueOnce(rawDetail(89, "Settled failure", "Body text"));
    await ticketsApi.create({
      category: "billing",
      title: "Settled failure",
      body: "Body text",
    });
    const nextKey = (
      invoke.mock.calls[3]?.[1] as { args?: { idempotencyKey?: string } }
    )?.args?.idempotencyKey;
    expect(nextKey).toBeTruthy();
    expect(nextKey).not.toBe(rejectedKey);
  });

  it("deduplicates concurrent reply and reuses Idempotency-Key across unsettled retries", async () => {
    // 1. Concurrent in-flight reply calls with identical payload are deduplicated
    let resolveConcurrent!: (value: unknown) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConcurrent = resolve;
        }),
    );

    const p1 = ticketsApi.reply(12, "Concurrent ping");
    const p2 = ticketsApi.reply(12, "Concurrent ping");
    expect(invoke).toHaveBeenCalledTimes(1);
    resolveConcurrent(rawDetail(12, "Ticket 12", "Concurrent ping", 200));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.messages[0]?.body).toBe("Concurrent ping");
    expect(r2.messages[0]?.body).toBe("Concurrent ping");

    // 2. Unsettled network error reuses the exact same server-side Idempotency-Key on retry (T-P0-2)
    invoke.mockRejectedValueOnce({ kind: "network", message: "offline" });
    await expect(ticketsApi.reply(12, "Ping")).rejects.toMatchObject({
      kind: "network",
    });

    const firstKey = (
      invoke.mock.calls[1]?.[1] as { args?: { idempotencyKey?: string } }
    )?.args?.idempotencyKey;
    expect(firstKey).toBeTruthy();

    invoke.mockResolvedValueOnce(rawDetail(12, "Ticket 12", "Ping", 201));
    const recovered = await ticketsApi.reply(12, "Ping");
    expect(recovered.messages[0]?.body).toBe("Ping");
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenNthCalledWith(
      3,
      "relay_call",
      expect.objectContaining({
        endpoint: "tickets.reply",
        args: expect.objectContaining({
          path: { id: "12" },
          body: { body: "Ping" },
          idempotencyKey: firstKey,
        }),
      }),
    );

    // 3. Settled business refusal rotates to a fresh Idempotency-Key on the next attempt
    invoke.mockRejectedValueOnce({
      kind: "invalidRequest",
      status: 400,
      message: "ticket closed",
    });
    await expect(ticketsApi.reply(12, "Settled fail")).rejects.toMatchObject({
      kind: "invalidRequest",
    });
    const rejectedKey = (
      invoke.mock.calls[3]?.[1] as { args?: { idempotencyKey?: string } }
    )?.args?.idempotencyKey;
    expect(rejectedKey).toBeTruthy();

    invoke.mockResolvedValueOnce(
      rawDetail(12, "Ticket 12", "Settled fail", 202),
    );
    await ticketsApi.reply(12, "Settled fail");
    const nextKey = (
      invoke.mock.calls[4]?.[1] as { args?: { idempotencyKey?: string } }
    )?.args?.idempotencyKey;
    expect(nextKey).toBeTruthy();
    expect(nextKey).not.toBe(rejectedKey);
  });
});
