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
  /** 实测延迟最低的可达镜像（后端新版可选字段，与 preferredOrigin 区分） */
  fastestOrigin?: string | null;
  wsProbeOk: boolean | null;
  wsProbeLatencyMs: number | null;
  wsProbeError: string | null;
  origins: NetworkSelfCheckOriginResult[];
  summary: string;
}

export async function runNetworkSelfCheck(): Promise<NetworkSelfCheckReport> {
  return invoke<NetworkSelfCheckReport>("run_network_self_check");
}
