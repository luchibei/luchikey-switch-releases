import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { LifeBuoy } from "lucide-react";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { Dialog, DialogContent } from "@/components/ui/dialog";

const contact = vi.hoisted(() => ({ open: vi.fn(), hasChannels: true }));

vi.mock("@/components/luchikey/support/contact/ContactCenter", () => ({
  useContactSupport: () => contact,
}));

import { TicketsHeader } from "@/components/luchikey/support/TicketParts";

function renderHeader(urgentContact: boolean) {
  render(
    <Dialog open>
      <DialogContent>
        <TicketsHeader
          icon={LifeBuoy}
          title="我的工单"
          description="说明"
          urgentContact={urgentContact}
        />
      </DialogContent>
    </Dialog>,
  );
}

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

beforeEach(() => {
  contact.open.mockReset();
  contact.hasChannels = true;
});

describe("TicketsHeader urgent contact link", () => {
  it("opens contact support for urgent cases without offering another ticket", async () => {
    const user = userEvent.setup();
    renderHeader(true);

    await user.click(screen.getByRole("button", { name: "急事？联系客服" }));
    expect(contact.open).toHaveBeenCalledWith({
      topic: "工单之外的紧急问题",
      detail: undefined,
      fromTickets: true,
    });
  });

  it("stays hidden when the site has no contact channels", () => {
    contact.hasChannels = false;
    renderHeader(true);
    expect(screen.queryByRole("button", { name: "急事？联系客服" })).toBeNull();
  });

  it("is off by default", () => {
    renderHeader(false);
    expect(screen.queryByRole("button", { name: "急事？联系客服" })).toBeNull();
  });
});
