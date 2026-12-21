import { createPayloadIntent } from "../pageIntent";

export type FocusKeyField = "group" | "expiry" | "quota" | "models" | "ip";

export interface FocusKeyIntentPayload {
  keyId?: number;
  keyName?: string;
  openEdit?: boolean;
  focusField?: FocusKeyField;
}

const focusKeyIntent = createPayloadIntent<FocusKeyIntentPayload>();

export const requestFocusKey = focusKeyIntent.request;
export const takeFocusKeyPayload = focusKeyIntent.take;
export const clearFocusKeyIntent = focusKeyIntent.clear;
export const subscribeFocusKeyRequest = focusKeyIntent.subscribe;
