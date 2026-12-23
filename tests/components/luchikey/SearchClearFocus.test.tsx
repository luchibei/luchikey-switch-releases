import { useState } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { EDITION_MESSAGES } from "@/i18n/brand";
import { KeysToolbar } from "@/components/luchikey/keys/KeysToolbar";
import { V3SearchBox } from "@/components/luchikey/status/V3SearchBox";

beforeAll(() => {
  i18n.addResourceBundle("zh", "translation", EDITION_MESSAGES.zh, true, true);
});

describe("Search clear button focus restoration", () => {
  it("returns focus to KeysToolbar search input after clicking clear", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [query, setQuery] = useState("prod");
      return (
        <KeysToolbar
          query={query}
          onQueryChange={setQuery}
          status="all"
          onStatusChange={() => undefined}
          counts={{
            all: 1,
            active: 1,
            inactive: 0,
            quota_exhausted: 0,
            expired: 0,
          }}
          sort="created"
          onSortChange={() => undefined}
          showViewToggle={false}
          dense={false}
          onDenseChange={() => undefined}
          total={1}
          shown={1}
          filtering
        />
      );
    }

    render(<Harness />);
    const input = screen.getByRole("searchbox");
    const clearBtn = screen.getByRole("button", { name: "清除搜索" });
    await user.click(clearBtn);
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
  });

  it("returns focus to V3SearchBox input after clicking clear", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [query, setQuery] = useState("claude");
      return <V3SearchBox query={query} onQueryChange={setQuery} />;
    }

    render(<Harness />);
    const input = screen.getByRole("searchbox");
    const clearBtn = screen.getByRole("button", { name: /清除搜索|清空/ });
    await user.click(clearBtn);
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
  });
});
