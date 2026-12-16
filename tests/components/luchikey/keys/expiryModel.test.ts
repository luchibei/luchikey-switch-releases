import { describe, expect, it } from "vitest";
import {
  daysUntil,
  extendFrom,
  fromLocalInput,
  toLocalInput,
} from "@/components/luchikey/keys/expiryModel";

describe("expiryModel", () => {
  it("extends from the later of now and the current expiry", () => {
    const now = Date.parse("2026-06-01T10:00:00.000Z");
    const past = "2026-05-01T10:00:00.000Z";
    const future = "2026-06-10T10:00:00.000Z";

    expect(extendFrom(past, 7, now)).toBe("2026-06-08T10:00:00.000Z");
    expect(extendFrom(future, 7, now)).toBe("2026-06-17T10:00:00.000Z");
    expect(extendFrom(null, 30, now)).toBe("2026-07-01T10:00:00.000Z");
  });

  it("rounds a custom time up to whole days between 1 and 3650", () => {
    const now = Date.parse("2026-06-01T10:00:00.000Z");
    expect(daysUntil("2026-06-01T11:00:00.000Z", now)).toBe(1);
    expect(daysUntil("2026-06-02T11:00:00.000Z", now)).toBe(2);
    expect(daysUntil("2040-01-01T00:00:00.000Z", now)).toBe(3650);
  });

  it("round-trips datetime-local in the local time zone", () => {
    const iso = fromLocalInput("2026-08-15T14:45");
    expect(iso).not.toBeNull();
    expect(toLocalInput(iso)).toBe("2026-08-15T14:45");
    expect(fromLocalInput("2026-02-30T10:00")).toBeNull();
    expect(toLocalInput("invalid")).toBe("");
  });
});
