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

  it("reconciles unsettled create failure via list+get instead of creating a duplicate ticket", async () => {
    // 1st attempt: server saved it, but client got timeout
    invoke.mockRejectedValueOnce({ kind: "timeout", message: "timed out" });

    await expect(
      ticketsApi.create({
        category: "billing",
        title: "Lost response",
        body: "Body text",
      }),
    ).rejects.toMatchObject({ kind: "timeout" });

    // 2nd attempt: reconciles via tickets.list + tickets.get and recovers existing ticket
    invoke
      .mockResolvedValueOnce({
        items: [rawTicket(88, "Lost response", "billing")],
        total: 1,
        page: 1,
        page_size: 20,
        pages: 1,
      })
      .mockResolvedValueOnce(rawDetail(88, "Lost response", "Body text"));

    const recovered = await ticketsApi.create({
      category: "billing",
      title: "Lost response",
      body: "Body text",
    });

    expect(recovered.ticket.id).toBe(88);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke).not.toHaveBeenNthCalledWith(
      2,
      "relay_call",
      expect.objectContaining({ endpoint: "tickets.create" }),
    );
  });

  it("deduplicates concurrent reply and reconciles unsettled reply failure", async () => {
    invoke.mockRejectedValueOnce({ kind: "network", message: "offline" });
    await expect(ticketsApi.reply(12, "Ping")).rejects.toMatchObject({
      kind: "network",
    });

    invoke.mockResolvedValueOnce(rawDetail(12, "Ticket 12", "Ping", 201));
    const recovered = await ticketsApi.reply(12, "Ping");
    expect(recovered.messages[0]?.body).toBe("Ping");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      "relay_call",
      expect.objectContaining({ endpoint: "tickets.get" }),
    );
  });
});
