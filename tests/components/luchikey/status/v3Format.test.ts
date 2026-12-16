import { describe, expect, it } from "vitest";
import {
  filterV3Categories,
  formatV3Availability,
  formatV3Bucket,
  formatV3Rate,
  formatV3Slot,
  normalizeV3Range,
  v3CellStart,
  v3IncidentJumpEnd,
  v3IncidentMinutes,
  v3LiveLastSlot,
  v3PagingEnds,
  v3ZoneLabel,
  type V3Category,
} from "@/components/luchikey/status/v3Format";

const W_0100_0130 = {
  start: "2026-11-26T01:00:00Z",
  end: "2026-11-26T01:30:00Z",
};

describe("v3PagingEnds / v3LiveLastSlot", () => {
  it("computes older / newer ends from the shown window", () => {
    expect(v3PagingEnds(W_0100_0130, 5, 6)).toEqual({
      older: 1795654500,
      newer: 1795658100,
    });
    expect(v3LiveLastSlot(W_0100_0130.end, 5)).toBe(1795656300);
    expect(
      v3PagingEnds(
        { start: "2026-11-26T00:30:00Z", end: "2026-11-26T01:00:00Z" },
        5,
        6,
      )?.newer,
    ).toBe(1795656300);
  });

  it("returns null for unparsable windows and never yields NaN or 0", () => {
    expect(v3PagingEnds({ start: "", end: "" }, 5, 6)).toBeNull();
    expect(v3PagingEnds({ start: "x", end: W_0100_0130.end }, 5, 6)).toBeNull();
    expect(
      v3PagingEnds(
        { start: "1970-01-01T00:00:00Z", end: "1970-01-01T00:30:00Z" },
        5,
        6,
      ),
    ).toBeNull();
    expect(v3LiveLastSlot("", 5)).toBeNull();
  });

  it("treats interval 0 or cells 0 as 1", () => {
    expect(v3PagingEnds(W_0100_0130, 0, 0)).toEqual({
      older: 1795654800 - 60,
      newer: 1795656600,
    });
    expect(v3LiveLastSlot(W_0100_0130.end, 0)).toBe(1795656600 - 60);
  });
});

describe("formatV3Availability / Rate / Bucket", () => {
  it("keeps two decimals and never rounds a miss up to 100%", () => {
    expect(formatV3Availability(97.4612)).toBe("97.46%");
    expect(formatV3Availability(88.597)).toBe("88.6%");
    expect(formatV3Availability(100)).toBe("100%");
    expect(formatV3Availability(99.996)).toBe("99.99%");
    expect(formatV3Availability(120)).toBe("100%");
    expect(formatV3Availability(-3)).toBe("0%");
    expect(formatV3Availability(null)).toBe("—");
    expect(formatV3Availability(Number.NaN)).toBe("—");
    expect(formatV3Rate(0.625)).toBe("62.5%");
    expect(formatV3Rate(0.2)).toBe("20%");
  });

  it("writes first-token buckets as upper bounds", () => {
    expect(formatV3Bucket(2000)).toBe("≤ 2s");
    expect(formatV3Bucket(320)).toBe("≤ 0.32s");
    expect(formatV3Bucket(2147483647)).toBe("> 600s");
    expect(formatV3Bucket(null)).toBe("—");
  });
});

describe("formatV3Slot / v3CellStart / v3ZoneLabel", () => {
  const pad = (n: number) => String(n).padStart(2, "0");
  const short = (d: Date) =>
    `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

  it("formats a slot in local time, with both dates across midnight", () => {
    const from = new Date(2026, 11, 3, 14, 5);
    expect(formatV3Slot(from.toISOString(), 5)).toBe(`${short(from)}–14:10`);
    const late = new Date(2026, 11, 3, 23, 55);
    const next = new Date(2026, 11, 4, 0, 5);
    expect(formatV3Slot(late.toISOString(), 10)).toBe(
      `${short(late)}–${short(next)}`,
    );
    expect(formatV3Slot("not-a-date", 5)).toBe("not-a-date");
  });

  it("derives null-cell starts from the window start", () => {
    expect(v3CellStart("2026-11-26T01:00:00Z", 2, 5)).toBe(
      "2026-11-26T01:10:00.000Z",
    );
    expect(v3CellStart("", 2, 5)).toBeNull();
  });

  it("names the zone like the web page", () => {
    expect(v3ZoneLabel(480)).toEqual({ beijing: true });
    expect(v3ZoneLabel(-420)).toEqual({ beijing: false, label: "UTC-7" });
    expect(v3ZoneLabel(330)).toEqual({ beijing: false, label: "UTC+5:30" });
    expect(v3ZoneLabel(0)).toEqual({ beijing: false, label: "UTC" });
  });

  it("normalizes the availability range", () => {
    expect(normalizeV3Range("24h")).toBe("24h");
    expect(normalizeV3Range("30d")).toBe("30d");
    expect(normalizeV3Range("90d")).toBe("7d");
  });
});

const comp = (id: number, name: string, models: string[]) => ({
  id,
  name,
  description: null,
  model: models[0] ?? null,
  models,
  multiplier: null,
  health: "ok" as const,
  availability: 99,
  lastDataAt: null,
  cells: [],
  groupId: null,
});

const CATEGORIES: V3Category[] = [
  {
    id: 1,
    name: "Claude",
    description: null,
    availability: 99,
    components: [
      comp(10, "Claude 标准", ["claude-sonnet-4-5"]),
      comp(11, "Claude Max", ["claude-opus-4-1"]),
    ],
  },
  {
    id: 2,
    name: "OpenAI",
    description: null,
    availability: 98,
    components: [comp(20, "Codex", ["gpt-5.2-codex"]), comp(21, "GPT", [])],
  },
];

describe("filterV3Categories", () => {
  it("keeps whole categories on a category hit and matching components otherwise", () => {
    expect(filterV3Categories(CATEGORIES, "  openai ")).toHaveLength(1);
    expect(
      filterV3Categories(CATEGORIES, "OPUS")[0].components.map((c) => c.id),
    ).toEqual([11]);
    expect(filterV3Categories(CATEGORIES, "codex").map((c) => c.name)).toEqual([
      "OpenAI",
    ]);
    expect(filterV3Categories(CATEGORIES, "xyz")).toEqual([]);
    expect(filterV3Categories(CATEGORIES, " ")).toEqual(CATEGORIES);
  });

  it("does not modify its input", () => {
    const before = structuredClone(CATEGORIES);
    filterV3Categories(CATEGORIES, "opus");
    filterV3Categories(CATEGORIES, "claude");
    expect(CATEGORIES).toEqual(before);
  });
});

describe("incident helpers", () => {
  it("measures durations to now when still open", () => {
    const now = Date.parse("2026-11-26T01:30:00Z");
    expect(v3IncidentMinutes("2026-11-26T01:05:00Z", null, now)).toBe(25);
    expect(
      v3IncidentMinutes("2026-11-26T00:00:00Z", "2026-11-26T01:05:00Z", now),
    ).toBe(65);
    expect(v3IncidentMinutes("bad", null, now)).toBeNull();
    expect(v3IncidentMinutes("2026-11-26T02:00:00Z", null, now)).toBe(0);
  });

  it("jumps to a window around the incident start", () => {
    const live = {
      windowEnd: "2026-11-26T01:30:00Z",
      intervalMinutes: 5,
      cellCount: 6,
    };
    expect(v3IncidentJumpEnd("2026-11-25T20:00:00Z", live)).toBe(
      Date.parse("2026-11-25T20:00:00Z") / 1000 + 3 * 300,
    );
    expect(v3IncidentJumpEnd("2026-11-26T01:20:00Z", live)).toBe("latest");
    expect(v3IncidentJumpEnd("2026-11-18T00:00:00Z", live)).toBeNull();
    expect(v3IncidentJumpEnd("bad", live)).toBeNull();
  });
});
