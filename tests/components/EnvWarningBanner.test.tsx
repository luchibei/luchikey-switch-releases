import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EnvWarningBanner } from "@/components/env/EnvWarningBanner";
import type { EnvConflict } from "@/types/env";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/lib/api/env", () => ({
  deleteEnvVars: vi.fn(),
}));

const conflicts: EnvConflict[] = [
  {
    varName: "ANTHROPIC_AUTH_TOKEN",
    varValue: "sk-ant-1234567890abcdef",
    sourceType: "system",
    sourcePath: "HKEY_CURRENT_USER\\Environment",
  },
];

describe("EnvWarningBanner", () => {
  it("masks sensitive env values by default, toggles per-item reveal, and avoids nested paragraphs in confirmation description", () => {
    render(
      <EnvWarningBanner
        conflicts={conflicts}
        onDismiss={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: /env\.actions\.expand/ }),
    );

    expect(
      screen.queryByText(/sk-ant-1234567890abcdef/),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/sk-a\*{4,}/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "common.show" }));
    expect(screen.getByText(/sk-ant-1234567890abcdef/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "common.hide" }));
    expect(
      screen.queryByText(/sk-ant-1234567890abcdef/),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: /selectAll/i }));
    fireEvent.click(
      screen.getByRole("button", { name: /env\.actions\.deleteSelected/ }),
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("p p")).toBeNull();
  });
});
