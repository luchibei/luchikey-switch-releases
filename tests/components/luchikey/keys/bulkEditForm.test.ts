import { describe, expect, it } from "vitest";
import {
  INITIAL_BULK_EDIT_VALUES,
  bulkUpdateFromForm,
} from "@/components/luchikey/keys/bulkEditForm";

describe("bulkUpdateFromForm", () => {
  it("sends only the checked fields", () => {
    expect(bulkUpdateFromForm(INITIAL_BULK_EDIT_VALUES)).toEqual({
      problem: "nothingChecked",
    });
    expect(
      bulkUpdateFromForm({
        ...INITIAL_BULK_EDIT_VALUES,
        applyQuota: true,
        quota: "0",
      }),
    ).toEqual({ update: { quota: 0 } });
  });

  it("puts the main group first in groupIds", () => {
    expect(
      bulkUpdateFromForm({
        ...INITIAL_BULK_EDIT_VALUES,
        applyGroup: true,
        groupId: "3",
        applyExtraGroups: true,
        extraGroupIds: [5, 3, 7],
      }),
    ).toEqual({ update: { groupId: 3, groupIds: [3, 5, 7] } });
  });

  it("clears an IP list when the box is empty", () => {
    expect(
      bulkUpdateFromForm({
        ...INITIAL_BULK_EDIT_VALUES,
        applyIpWhitelist: true,
        ipWhitelist: "  \n ",
      }),
    ).toEqual({ update: { ipWhitelist: [] } });
  });

  it("refuses a past expiry", () => {
    const now = Date.parse("2026-06-01T10:00:00Z");
    expect(
      bulkUpdateFromForm(
        {
          ...INITIAL_BULK_EDIT_VALUES,
          applyExpiry: true,
          neverExpires: false,
          expiryAt: "2020-01-01T00:00",
        },
        now,
      ),
    ).toEqual({ problem: "badExpiry" });
  });
});
