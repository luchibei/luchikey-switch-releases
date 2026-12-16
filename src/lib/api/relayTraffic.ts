import { z } from "zod";
import { bool, list, num, optionalStr, relayCall, str } from "./relayGateway";

export type TrafficPeriod = "day" | "week" | "month" | "year";
export type TrafficView = "all" | "summary" | "details";

const TrafficItemSchema = z
  .object({
    event_id: str(),
    api_key_id: num(),
    request_id: str(),
    endpoint: str(),
    method: str(),
    started_at: str(),
    upload_bytes: num(),
    download_bytes: num(),
    status_code: num(),
    outcome: str(),
    request_complete: bool(true),
  })
  .transform((item) => ({
    eventId: item.event_id,
    apiKeyId: item.api_key_id,
    requestId: item.request_id,
    endpoint: item.endpoint,
    method: item.method,
    startedAt: item.started_at,
    uploadBytes: item.upload_bytes,
    downloadBytes: item.download_bytes,
    statusCode: item.status_code,
    outcome: item.outcome,
    requestComplete: item.request_complete,
  }));

const TrafficTrendSchema = z
  .object({
    bucket: str(),
    upload_bytes: num(),
    download_bytes: num(),
    total_bytes: num(),
    requests: num(),
  })
  .transform((point) => ({
    bucket: point.bucket,
    uploadBytes: point.upload_bytes,
    downloadBytes: point.download_bytes,
    totalBytes: point.total_bytes,
    requests: point.requests,
  }));

const TrafficReportSchema = z
  .object({
    upload_bytes: num(),
    download_bytes: num(),
    total_bytes: num(),
    requests: num(),
    items: list(TrafficItemSchema),
    trend: list(TrafficTrendSchema),
    has_more: bool(),
    next_cursor: optionalStr(),
    period: str(),
    start: str(),
    end: str(),
    timezone: str("UTC"),
    recorded_since: optionalStr(),
  })
  .transform((report) => ({
    uploadBytes: report.upload_bytes,
    downloadBytes: report.download_bytes,
    totalBytes: report.total_bytes,
    requests: report.requests,
    items: report.items,
    trend: report.trend,
    hasMore: report.has_more,
    nextCursor: report.next_cursor,
    period: report.period,
    start: report.start,
    end: report.end,
    timezone: report.timezone,
    recordedSince: report.recorded_since,
  }));

export type TrafficReport = z.output<typeof TrafficReportSchema>;

const TrafficKeySchema = z
  .object({
    id: num(),
    name: str(),
    deleted: bool(),
  })
  .transform((key) => ({
    id: key.id,
    name: key.name,
    deleted: key.deleted,
  }));

export type TrafficKey = z.output<typeof TrafficKeySchema>;

export interface TrafficReportQuery {
  period: TrafficPeriod;
  date?: string;
  apiKeyId?: number | null;
  view: TrafficView;
  cursor?: string | null;
  pageSize?: number;
}

export const TRAFFIC_PAGE_SIZE = 20;

export const trafficApi = {
  report: (query: TrafficReportQuery): Promise<TrafficReport> =>
    relayCall("usage.traffic", TrafficReportSchema, {
      query: {
        period: query.period,
        ...(query.date ? { date: query.date } : {}),
        view: query.view,
        ...(query.cursor ? { cursor: query.cursor } : {}),
        ...(query.apiKeyId !== undefined &&
          query.apiKeyId !== null && {
            api_key_id: String(query.apiKeyId),
          }),
        page_size: String(query.pageSize ?? TRAFFIC_PAGE_SIZE),
      },
    }),

  keys: (q: string): Promise<TrafficKey[]> =>
    relayCall("usage.trafficKeys", list(TrafficKeySchema), {
      query: { q: q.trim().slice(0, 256) },
    }),
};
