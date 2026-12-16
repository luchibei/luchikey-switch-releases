import { invoke } from "@tauri-apps/api/core";

export interface NetworkSelfCheckOriginResult {
  origin: string;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  error: string | null;
}

export interface NetworkSelfCheckReport {
  checkedAt: string;
  proxyRunning: boolean;
  proxyPort: number;
  loopbackReachable: boolean;
  loopbackConflict: string | null;
  systemProxyDetected: string | null;
  preferredOrigin: string | null;
  wsProbeOk: boolean | null;
  wsProbeLatencyMs: number | null;
  wsProbeError: string | null;
  origins: NetworkSelfCheckOriginResult[];
  summary: string;
}

export async function runNetworkSelfCheck(): Promise<NetworkSelfCheckReport> {
  return invoke<NetworkSelfCheckReport>("run_network_self_check");
}
