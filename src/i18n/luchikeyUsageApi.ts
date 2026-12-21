/**
 * 「用量 API」说明对话框文案，并进 `luchikey.usageApi.*`。
 * 三种语言的键和占位符必须一致（`tests/i18n/brand.test.ts` 检查）。
 */

type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  usageApi: {
    entry: "用量 API",
    title: "用量 API",
    intro: "按时间段拉取当前 API Key 的逐条用量和扣费，用于自动对账。",
    endpointLabel: "接口地址",
    auth: "将 API Key 写入环境变量 LUCHIKEY_API_KEY。请求头支持 Authorization: Bearer sk-...、x-api-key 或 x-goog-api-key。",
    parameters: "查询参数",
    name: "参数",
    description: "说明",
    params: {
      start_time:
        "必填。ISO 8601 UTC 起始时间（包含），例如 2026-01-01T00:00:00Z。",
      end_time: "必填。ISO 8601 UTC 结束时间（不包含），单次窗口不超过 31 天。",
      limit: "可选。每页条数，默认 100，最大 1000。",
      cursor: "可选。下一页游标，取自上次响应的 next_cursor。",
      format: "可选。json（默认）或 csv。",
    },
    examples: {
      curl: "拉取上一个完整小时",
      json: "JSON 响应",
      csv: "下载一页 CSV",
      python: "用 Python 3 每小时导入",
    },
    csvHelp:
      "返回 UTF-8 CSV 文本；分页游标与时间窗口通过响应头 X-Next-Cursor、X-Has-More 返回。",
    curlWindowsNote:
      "命令示例适用于 macOS / Linux（bash/zsh）；Windows 请在 Git Bash / WSL 中运行，或在 PowerShell 中改用 curl.exe 与 $env:LUCHIKEY_API_KEY。",
    pythonHelp: "从环境变量 LUCHIKEY_API_KEY 读取密钥，按小时分页拉取并汇总。",
    matchTitle: "关联自己的请求",
    match:
      "每条记录包含 request_id（与网关响应头 X-Request-Id 一致）及 created_at，可用于与本地业务日志精确关联。",
    exceptions:
      "同一请求若触发多阶段重试，仅最终结算记录会记入扣费金额；失败且未扣费的请求不会出现在对账列表中。",
    reconcileTitle: "每小时对账",
    availability:
      "建议在整点后 2–5 分钟再拉取上一个完整小时的数据，避开整点写入抖动。",
    regional:
      "start_time 与 end_time 均按 UTC 解释；若业务侧使用本地日期，请先换算为 UTC 时间区间。",
    delays:
      "异步结算或退款调账可能在请求结束后数分钟内入账，建议对最近 2 小时做滚动复核。",
    overlap:
      "接口按 [start_time, end_time) 半开区间过滤，连续整点窗口可无缝拼接、不重不漏。",
    settlement:
      "actual_cost 为退款前扣费，net_actual_cost 为退款后净扣费，对账请以 net_actual_cost 为准。",
    retention: "历史用量明细按站点保留策略存储，建议定期导出或归档至本地账本。",
    close: "关闭",
  },
};

const zhTW: Messages = {
  usageApi: {
    entry: "用量 API",
    title: "用量 API",
    intro: "依時間段拉取目前 API Key 的逐筆用量與扣費，用於自動對帳。",
    endpointLabel: "介面位址",
    auth: "將 API Key 寫入環境變數 LUCHIKEY_API_KEY。請求標頭支援 Authorization: Bearer sk-...、x-api-key 或 x-goog-api-key。",
    parameters: "查詢參數",
    name: "參數",
    description: "說明",
    params: {
      start_time:
        "必填。ISO 8601 UTC 起始時間（包含），例如 2026-01-01T00:00:00Z。",
      end_time:
        "必填。ISO 8601 UTC 結束時間（不包含），單次時間區間不超過 31 天。",
      limit: "選填。每頁筆數，預設 100，最大 1000。",
      cursor: "選填。下一頁游標，取自上次回應的 next_cursor。",
      format: "選填。json（預設）或 csv。",
    },
    examples: {
      curl: "拉取上一個完整小時",
      json: "JSON 回應",
      csv: "下載一頁 CSV",
      python: "用 Python 3 每小時匯入",
    },
    csvHelp:
      "回傳 UTF-8 CSV 文字；分頁游標與時間區間透過回應標頭 X-Next-Cursor、X-Has-More 回傳。",
    curlWindowsNote:
      "指令範例適用於 macOS / Linux（bash/zsh）；Windows 請在 Git Bash / WSL 中執行，或在 PowerShell 中改用 curl.exe 與 $env:LUCHIKEY_API_KEY。",
    pythonHelp: "從環境變數 LUCHIKEY_API_KEY 讀取金鑰，依小時分頁拉取並彙總。",
    matchTitle: "關聯自己的請求",
    match:
      "每筆紀錄包含 request_id（與閘道回應標頭 X-Request-Id 一致）及 created_at，可用於與本機業務日誌精確關聯。",
    exceptions:
      "同一請求若觸發多階段重試，僅最終結算紀錄會記入扣費金額；失敗且未扣費的請求不會出現在對帳列表中。",
    reconcileTitle: "每小時對帳",
    availability:
      "建議在整點後 2–5 分鐘再拉取上一個完整小時的資料，避開整點寫入抖動。",
    regional:
      "start_time 與 end_time 均依 UTC 解釋；若業務端使用本機日期，請先換算為 UTC 時間區間。",
    delays:
      "非同步結算或退款調帳可能在請求結束後數分鐘內入帳，建議對最近 2 小時做滾動覆核。",
    overlap:
      "介面依 [start_time, end_time) 半開區間過濾，連續整點時間區間可無縫拼接、不重不漏。",
    settlement:
      "actual_cost 為退款前扣費，net_actual_cost 為退款後淨扣費，對帳請以 net_actual_cost 為準。",
    retention: "歷史用量明細依站點保留策略儲存，建議定期匯出或歸檔至本機帳本。",
    close: "關閉",
  },
};

const en: Messages = {
  usageApi: {
    entry: "Usage API",
    title: "Usage API",
    intro:
      "Fetch per-request usage and billing records for the active API key over a time window for automated reconciliation.",
    endpointLabel: "Endpoint",
    auth: "Store your API key in LUCHIKEY_API_KEY. Accepted headers: Authorization: Bearer sk-..., x-api-key, or x-goog-api-key.",
    parameters: "Query parameters",
    name: "Parameter",
    description: "Description",
    params: {
      start_time:
        "Required. Inclusive ISO 8601 UTC start timestamp, e.g. 2026-01-01T00:00:00Z.",
      end_time:
        "Required. Exclusive ISO 8601 UTC end timestamp; max window is 31 days.",
      limit: "Optional. Page size, default 100, max 1000.",
      cursor: "Optional. Pagination cursor from the previous next_cursor.",
      format: "Optional. json (default) or csv.",
    },
    examples: {
      curl: "Fetch last full hour",
      json: "JSON response",
      csv: "Download a CSV page",
      python: "Hourly import with Python 3",
    },
    csvHelp:
      "Returns UTF-8 CSV; pagination cursor and flags are returned in X-Next-Cursor and X-Has-More headers.",
    curlWindowsNote:
      "Examples use bash/zsh syntax; on Windows, run in Git Bash / WSL or use curl.exe with $env:LUCHIKEY_API_KEY in PowerShell.",
    pythonHelp:
      "Reads LUCHIKEY_API_KEY from the environment and paginates through the previous hour.",
    matchTitle: "Correlating your requests",
    match:
      "Each record includes request_id (matching the X-Request-Id response header) and created_at for exact correlation with your logs.",
    exceptions:
      "If a request retries internally, only the settled record carries charges; uncharged failures are omitted.",
    reconcileTitle: "Hourly reconciliation",
    availability:
      "Poll 2–5 minutes after the top of the hour for the previous full hour.",
    regional:
      "start_time and end_time are evaluated in UTC; convert local dates to UTC ranges.",
    delays:
      "Async settlements and refund adjustments can land a few minutes after completion; re-check the last 2 hours.",
    overlap:
      "The [start_time, end_time) half-open window chains seamlessly without duplicates or gaps.",
    settlement:
      "actual_cost is pre-refund and net_actual_cost is post-refund; reconcile against net_actual_cost.",
    retention:
      "Historical records follow the site retention policy; archive periodically to your ledger.",
    close: "Close",
  },
};

export const USAGE_API_MESSAGES = {
  zh,
  "zh-TW": zhTW,
  en,
} as const;
