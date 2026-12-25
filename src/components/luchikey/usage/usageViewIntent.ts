import { createPayloadIntent } from "../pageIntent";

export interface UsageViewIntentPayload {
  tab?: "logs" | "errors" | "traffic";
  groupId?: number | null;
  apiKeyId?: number | null;
  model?: string | null;
}

const usageViewIntent = createPayloadIntent<UsageViewIntentPayload>();

export const requestUsageView = usageViewIntent.request;
export const takeUsageViewPayload = usageViewIntent.take;
export const clearUsageViewIntent = usageViewIntent.clear;
export const subscribeUsageViewRequest = usageViewIntent.subscribe;
