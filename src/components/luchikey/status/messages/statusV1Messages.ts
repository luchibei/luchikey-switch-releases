/**
 * 服务状态 V1 卡片的文案（luchikey.status.v1.*）。挂在 i18n/luchikeyStatus.ts 的 status 下，
 * 三种语言键必须一致。健康说明照网页 zh/dashboard.ts 的 healthReason。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  dialogLatency: "对话延迟 {{value}}",
  endpointPing: "端点 PING {{value}}",
  extraModels: "+{{n}} 模型",
  empty: "管理员还没有配置要探测的渠道。",
  status: {
    operational: "正常",
    degraded: "性能下降",
    failed: "失败",
    error: "错误",
  },
  healthReason: {
    healthy: "本轮探测正常",
    slow_response: "可用，但响应较慢",
    live_traffic_degraded: "近期用户请求有较多失败",
    confirming_recovery: "已恢复一次，等待下次确认",
    live_traffic_succeeded: "探测受限，近期仍有用户请求成功",
    coverage_incomplete: "部分账号受限，尚未确认全组故障",
    pool_unavailable: "已连续三轮确认不可用",
    confirming_failure: "本轮未成功，正在确认是否持续故障",
    partial_recovered: "部分账号受限，备用账号探测成功",
  },
};

const zhTW: Messages = {
  dialogLatency: "對話延遲 {{value}}",
  endpointPing: "端點 PING {{value}}",
  extraModels: "+{{n}} 模型",
  empty: "管理員還沒有設定要探測的通道。",
  status: {
    operational: "正常",
    degraded: "效能下降",
    failed: "失敗",
    error: "錯誤",
  },
  healthReason: {
    healthy: "本輪探測正常",
    slow_response: "可用，但回應較慢",
    live_traffic_degraded: "近期使用者請求有較多失敗",
    confirming_recovery: "已恢復一次，等待下次確認",
    live_traffic_succeeded: "探測受限，近期仍有使用者請求成功",
    coverage_incomplete: "部分帳號受限，尚未確認全組故障",
    pool_unavailable: "已連續三輪確認不可用",
    confirming_failure: "本輪未成功，正在確認是否持續故障",
    partial_recovered: "部分帳號受限，備用帳號探測成功",
  },
};

const en: Messages = {
  dialogLatency: "Chat latency {{value}}",
  endpointPing: "Endpoint ping {{value}}",
  extraModels: "+{{n}} models",
  empty: "No channels are being monitored yet.",
  status: {
    operational: "Operational",
    degraded: "Degraded",
    failed: "Failed",
    error: "Error",
  },
  healthReason: {
    healthy: "Latest probe succeeded",
    slow_response: "Available with a slow response",
    live_traffic_degraded: "Recent user requests have elevated failures",
    confirming_recovery: "One recovery observed; awaiting confirmation",
    live_traffic_succeeded:
      "Probe limited; recent user requests still succeeded",
    coverage_incomplete: "Some accounts limited; full outage not confirmed",
    pool_unavailable: "Unavailable for three confirmed rounds",
    confirming_failure: "Probe failed; checking whether the failure persists",
    partial_recovered: "Some accounts limited; backup probe succeeded",
  },
};

export const STATUS_V1_MESSAGES = { zh, "zh-TW": zhTW, en } as const;

/** 网关会下发的 health_reason（未知值不显示，免得露出内部代码） */
export const V1_HEALTH_REASONS = [
  "healthy",
  "slow_response",
  "live_traffic_degraded",
  "confirming_recovery",
  "live_traffic_succeeded",
  "coverage_incomplete",
  "pool_unavailable",
  "confirming_failure",
  "partial_recovered",
] as const;
