import { createPayloadIntent } from "../pageIntent";

export interface StatusFocusIntentPayload {
  groupId?: number;
  groupName?: string;
  componentName?: string;
}

const statusIntent = createPayloadIntent<StatusFocusIntentPayload>();

export const requestStatusFocus = statusIntent.request;
export const peekStatusFocusPayload = statusIntent.peek;
export const takeStatusFocusPayload = statusIntent.take;
export const clearStatusIntent = statusIntent.clear;
export const subscribeStatusFocusRequest = statusIntent.subscribe;
