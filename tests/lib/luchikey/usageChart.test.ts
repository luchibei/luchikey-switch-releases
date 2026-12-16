import { describe, expect, it } from "vitest";
import {
  bucketLabel,
  fillBuckets,
  fillDays,
  formatMetric,
  metricValue,
  sortShares,
  spokenBucketLabel,
  topShares,
  trendBuckets,
  trendRows,
} from "@/lib/luchikey/usageChart";

const item = (
  name: string,
  actualCost: number,
  totalTokens = 0,
  requests = 0,
) => ({
  name,
  actualCost,
  totalTokens,
  requests,
});

describe("usage charts", () => {
  it("reads and formats the chosen metric", () => {
    const point = item("x", 1.5, 2400, 7);
    expect(metricValue(point, "cost")).toBe(1.5);
    expect(metricValue(point, "tokens")).toBe(2400);
    expect(metricValue(point, "requests")).toBe(7);
    expect(metricValue(item("x", -1), "cost")).toBe(0);
    expect(formatMetric(0.25, "cost", "en")).toBe("$0.2500");
    expect(formatMetric(12, "cost", "en")).toBe("$12.00");
    expect(formatMetric(2400, "tokens", "en")).toBe("2.4K");
    expect(formatMetric(7, "requests", "en")).toBe("7");
  });

  it("labels buckets by hour or by day", () => {
    expect(bucketLabel("2026-11-24 13:00", "hour")).toBe("13:00");
    expect(bucketLabel("2026-11-24", "day")).toBe("11/24");
    expect(bucketLabel("2026-11-24 13:00", "day")).toBe("11/24");
    expect(bucketLabel("week 47", "day")).toBe("week 47");
  });

  it("spells days out for screen readers in the reader's language", () => {
    expect(spokenBucketLabel("2026-11-28", "day", "zh")).toBe("11月28日");
    expect(spokenBucketLabel("2026-11-28", "day", "zh-TW")).toBe("11月28日");
    expect(spokenBucketLabel("2026-11-28", "day", "en")).toMatch(/^Nov\s28$/);
    // 按小时仍念钟点；认不出的照原样；不存在的日期和认不出的语言退回横轴写法
    expect(spokenBucketLabel("2026-11-28 13:00", "hour", "zh")).toBe("13:00");
    expect(spokenBucketLabel("week 47", "day", "en")).toBe("week 47");
    expect(spokenBucketLabel("2026-02-30", "day", "zh")).toBe("2/30");
    expect(spokenBucketLabel("2026-11-28", "day", "not a locale!")).toBe(
      "11/28",
    );
  });

  it("names the same day as the axis for every day of a leap year", () => {
    const start = Date.UTC(2024, 0, 1);
    for (let index = 0; index < 366; index += 1) {
      const date = new Date(start + index * 24 * 60 * 60 * 1000);
      const day = date.toISOString().slice(0, 10);
      const month = date.getUTCMonth() + 1;
      const dayOfMonth = date.getUTCDate();
      // 横轴的「11/28」和读屏的「11月28日」说的是同一天，不受本机时区影响
      expect(bucketLabel(day, "day")).toBe(`${month}/${dayOfMonth}`);
      expect(spokenBucketLabel(day, "day", "zh")).toBe(
        `${month}月${dayOfMonth}日`,
      );
      expect(spokenBucketLabel(day, "day", "en")).toMatch(
        new RegExp(`^[A-Z][a-z]{2,3}\\s${dayOfMonth}$`),
      );
    }
  });

  it("keeps the top rows and folds the rest", () => {
    const { rows, others } = topShares(
      [item("a", 5), item("b", 3), item("c", 1), item("d", 1), item("zero", 0)],
      "cost",
      2,
    );
    expect(rows.map((row) => row.name)).toEqual(["a", "b"]);
    expect(rows[0].share).toBe(0.5);
    expect(others).toEqual({ count: 2, value: 2, share: 0.2 });
    expect(topShares([item("a", 1)], "cost", 5).others).toBeNull();
  });

  it("fills the days the gateway left out", () => {
    const days = fillDays(
      [{ date: "2026-11-23", value: 2 }],
      "2026-11-22",
      3,
      (date) => ({ date, value: 0 }),
    );
    expect(days).toEqual([
      { date: "2026-11-22", value: 0 },
      { date: "2026-11-23", value: 2 },
      { date: "2026-11-24", value: 0 },
    ]);
    const raw = [{ date: "x", value: 1 }];
    expect(fillDays(raw, "bad", 3, (date) => ({ date, value: 0 }))).toEqual(
      raw,
    );
  });

  it("lists every day of the period", () => {
    expect(
      trendBuckets(
        { startDate: "2026-11-19", endDate: "2026-11-25" },
        "day",
        [],
      ),
    ).toEqual([
      "2026-11-19",
      "2026-11-20",
      "2026-11-21",
      "2026-11-22",
      "2026-11-23",
      "2026-11-24",
      "2026-11-25",
    ]);
    // 跨月
    expect(
      trendBuckets(
        { startDate: "2026-10-30", endDate: "2026-11-02" },
        "day",
        [],
      ),
    ).toEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02"]);
    // 日期不对：空（照网关给的画）
    expect(
      trendBuckets({ startDate: "bad", endDate: "2026-11-25" }, "day", []),
    ).toEqual([]);
    expect(
      trendBuckets(
        { startDate: "2026-11-25", endDate: "2026-11-24" },
        "day",
        [],
      ),
    ).toEqual([]);
  });

  it("fills hours only between the gateway's own first and last bucket", () => {
    const today = { startDate: "2026-11-25", endDate: "2026-11-25" };
    // 网关只回有用量的小时，顺序也不一定：中间空着的补上，两头不补
    expect(
      trendBuckets(today, "hour", ["2026-11-25 09:00", "2026-11-25 06:00"]),
    ).toEqual([
      "2026-11-25 06:00",
      "2026-11-25 07:00",
      "2026-11-25 08:00",
      "2026-11-25 09:00",
    ]);
    // 网关按它自己的时区写小时（默认北京时间）：本机在别的时区时，桶可以跨到前一天，
    // 照网关的钟点数，不掺进本机的 0 点到现在
    expect(
      trendBuckets(today, "hour", ["2026-11-24 23:00", "2026-11-25 01:00"]),
    ).toEqual(["2026-11-24 23:00", "2026-11-25 00:00", "2026-11-25 01:00"]);
    // 没有桶、或者有认不出的桶名：不补，照网关给的画
    expect(trendBuckets(today, "hour", [])).toEqual([]);
    expect(
      trendBuckets(today, "hour", ["2026-11-25 09:00", "2026-11-25T10:00"]),
    ).toEqual([]);
    expect(trendBuckets(today, "hour", ["2026-11-25 24:00"])).toEqual([]);
  });

  it("never mixes the gateway's hours with this PC's clock", () => {
    // 纽约下午两点半看「今天」：网关回的是北京时间 13:00 到次日 03:00 的桶
    const gateway = ["2026-11-25 13:00", "2026-11-26 03:00"];
    const filled = fillBuckets(
      gateway.map((bucket) => ({ bucket, value: 1 })),
      trendBuckets(
        { startDate: "2026-11-25", endDate: "2026-11-25" },
        "hour",
        gateway,
      ),
      (bucket) => ({ bucket, value: 0 }),
    );
    // 13:00 到次日 03:00 一共 15 个小时，每个钟点只出现一次
    expect(filled).toHaveLength(15);
    expect(new Set(filled.map((point) => point.bucket)).size).toBe(15);
    expect(filled[0].bucket).toBe("2026-11-25 13:00");
    expect(filled[14].bucket).toBe("2026-11-26 03:00");
  });

  it("fills the buckets the gateway left out and keeps extra ones", () => {
    const point = (bucket: string, value: number) => ({ bucket, value });
    const filled = fillBuckets(
      [point("2026-11-23", 2), point("2026-11-27", 5)],
      ["2026-11-22", "2026-11-23", "2026-11-24"],
      (bucket) => point(bucket, 0),
    );
    expect(filled).toEqual([
      point("2026-11-22", 0),
      point("2026-11-23", 2),
      point("2026-11-24", 0),
      point("2026-11-27", 5),
    ]);
    // 没有该有的桶时照网关给的（按时间排好）
    expect(
      fillBuckets(
        [point("2026-11-25 09:00", 1), point("2026-11-25 03:00", 4)],
        [],
        (bucket) => point(bucket, 0),
      ),
    ).toEqual([point("2026-11-25 03:00", 4), point("2026-11-25 09:00", 1)]);
  });

  it("sorts shares and computes trendRows with cacheRate", () => {
    const shares = [
      {
        name: "b",
        requests: 2,
        totalTokens: 200,
        standardCost: 0.2,
        actualCost: 0.1,
      },
      {
        name: "a",
        requests: 5,
        totalTokens: 100,
        standardCost: 0.5,
        actualCost: 0.3,
      },
    ];
    expect(sortShares(shares, "requests", "asc").map((s) => s.name)).toEqual([
      "b",
      "a",
    ]);
    expect(sortShares(shares, "standard", "desc").map((s) => s.name)).toEqual([
      "a",
      "b",
    ]);

    const rows = trendRows(
      [
        {
          bucket: "2026-12-01",
          requests: 1,
          inputTokens: 600,
          outputTokens: 200,
          cacheCreationTokens: 100,
          cacheReadTokens: 300,
          totalTokens: 1200,
          standardCost: 0.05,
          actualCost: 0.03,
        },
        {
          bucket: "2026-12-02",
          requests: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheCreationTokens: 0,
          cacheReadTokens: 0,
          totalTokens: 0,
          standardCost: 0,
          actualCost: 0,
        },
      ],
      "day",
    );
    expect(rows[0]?.cacheRate).toBeCloseTo(0.3);
    expect(rows[1]?.cacheRate).toBeNull();
  });
});
