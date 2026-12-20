/**
 * 账户用量「错误请求」列表与详情的扩展文案，并进 `luchikey.usageErrors.*`。
 * 三种语言的键和占位符必须一致（`tests/i18n/brand.test.ts` 检查）。
 */

type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  usageErrors: {
    diagnosis: {
      thinking:
        "当前分组或模型不支持开启 thinking / reasoning_effort（或传了不支持的 none/xhigh 档位）。请关闭思考参数或切换兼容推理强度的模型。",
      imageGen:
        "当前分组未开启生图能力或客户端附带了 image_gen 工具声明。请改用启用生图的分组，或关闭客户端生图/图像工具特性。",
      balance:
        "当前账号可用余额或分组额度不足，请前往充值 / 兑换或每日签到领取可用额度后再重试。",
      model:
        "请确认传递的是标准模型 Slug（例如 gpt-6.1-sol、claude-sonnet-4-6、gemini-3.8-flash），切勿使用带空格的展示名，可在 /v1/models 或模型广场复制精确 ID。",
      sessionBound:
        "该会话上下文绑定了原上游账号，当前账号暂不可用。请新开对话继续，或在密钥设置中切换分组。",
      rateLimit:
        "触发了每分钟请求速率（RPM）或账号并发上限。请稍后重试，或为不同客户端拆分独立 API 密钥。",
      upstream:
        "上游响应流中途断开或上游容量暂时拥堵。请稍后重试；若是异步生图，请沿用原 client_job_id 恢复查询而非盲目重提。",
      generic:
        "请保留上方的请求 ID，结合错误信息与状态码核对 Key 的分组、模型 ID 及请求参数；需要协助可直接提交工单。",
    },
    peerReset:
      "上游连接被对端重置（{{protocol}}）。内容可能不完整，请勿自动重试同一请求。",
    clientHttpStatus: "客户端实际 HTTP 状态码",
    streamFailedAfterHeaders:
      "HTTP 响应头已发送，随后流式响应失败；HTTP 200 不表示生成已完成。",
    gatewayErrorBody: "网关生成的错误详情",
    resetReason: "重置原因",
    requestType: "请求方式",
    status200: "200 — 响应头发送后流失败",
    sort: {
      label: "排序",
      newest: "时间：新→旧",
      oldest: "时间：旧→新",
      statusDesc: "状态码：高→低",
      statusAsc: "状态码：低→高",
      modelAsc: "模型：A→Z",
      modelDesc: "模型：Z→A",
    },
    tabWithCount: "错误请求 {{count}}",
    countTitle: "这段时间有 {{formatted}} 条错误请求",
    countTitle_one: "这段时间有 {{formatted}} 条错误请求",
    countTitle_other: "这段时间有 {{formatted}} 条错误请求",
  },
};

const zhTW: Messages = {
  usageErrors: {
    diagnosis: {
      thinking:
        "目前分組或模型不支援開啟 thinking / reasoning_effort（或傳入了不支援的 none/xhigh 檔位）。請關閉思考參數或切換相容推理強度的模型。",
      imageGen:
        "目前分組未開啟生圖能力或用戶端附帶了 image_gen 工具宣告。請改用啟用生圖的分組，或關閉用戶端生圖/圖像工具特性。",
      balance:
        "目前帳號可用餘額或分組額度不足，請前往儲值 / 兌換或每日簽到領取可用額度後再重試。",
      model:
        "請確認傳遞的是標準模型 Slug（例如 gpt-6.1-sol、claude-sonnet-4-6、gemini-3.8-flash），切勿使用帶空格的顯示名稱，可在 /v1/models 或模型廣場複製精確 ID。",
      sessionBound:
        "此會話上下文綁定了原上游帳號，目前帳號暫時不可用。請新開對話繼續，或在金鑰設定中切換分組。",
      rateLimit:
        "觸發了每分鐘請求速率（RPM）或帳號併發上限。請稍後重試，或為不同用戶端拆分獨立 API 金鑰。",
      upstream:
        "上游回應串流中途斷開或上游容量暫時壅塞。請稍後重試；若為非同步生圖，請沿用原 client_job_id 恢復查詢而非盲目重提。",
      generic:
        "請保留上方的請求 ID，結合錯誤訊息與狀態碼核對 Key 的分組、模型 ID 及請求參數；需要協助可直接提交工單。",
    },
    peerReset:
      "上游連線被對端重設（{{protocol}}）。內容可能不完整，請勿自動重試同一請求。",
    clientHttpStatus: "用戶端實際 HTTP 狀態碼",
    streamFailedAfterHeaders:
      "HTTP 回應標頭已傳送，隨後串流回應失敗；HTTP 200 不表示生成已完成。",
    gatewayErrorBody: "閘道產生的錯誤詳情",
    resetReason: "重設原因",
    requestType: "請求方式",
    status200: "200 — 回應標頭傳送後串流失敗",
    sort: {
      label: "排序",
      newest: "時間：新→舊",
      oldest: "時間：舊→新",
      statusDesc: "狀態碼：高→低",
      statusAsc: "狀態碼：低→高",
      modelAsc: "模型：A→Z",
      modelDesc: "模型：Z→A",
    },
    tabWithCount: "錯誤請求 {{count}}",
    countTitle: "這段時間有 {{formatted}} 筆錯誤請求",
    countTitle_one: "這段時間有 {{formatted}} 筆錯誤請求",
    countTitle_other: "這段時間有 {{formatted}} 筆錯誤請求",
  },
};

const en: Messages = {
  usageErrors: {
    diagnosis: {
      thinking:
        "The current group or model does not support thinking / reasoning_effort (or an unsupported none/xhigh level was sent). Turn off thinking or switch to a compatible model.",
      imageGen:
        "Image generation is not enabled for this group, or the client sent an image_gen tool declaration. Use a group with image generation enabled or turn off the client image tool.",
      balance:
        "Available account balance or group quota is insufficient. Top up, redeem a code, or claim your daily check-in quota and try again.",
      model:
        "Make sure you send a standard model slug (for example gpt-6.1-sol, claude-sonnet-4-6, or gemini-3.8-flash) rather than a display name with spaces. Copy the exact ID from /v1/models or Pricing.",
      sessionBound:
        "This session is bound to an upstream account that is currently unavailable. Start a new conversation or switch groups in the key settings.",
      rateLimit:
        "Hit the requests-per-minute (RPM) or account concurrency limit. Wait a moment and retry, or split separate API keys across clients.",
      upstream:
        "The upstream response stream broke mid-flight or upstream capacity is temporarily congested. Retry shortly; for async image jobs, poll with the original client_job_id instead of resubmitting.",
      generic:
        "Keep the request ID above and check the key's group, model ID, and request parameters against the message and status code; open a ticket if you need help.",
    },
    peerReset:
      "Upstream connection was reset by peer ({{protocol}}). The content may be incomplete; do not automatically retry the same request.",
    clientHttpStatus: "Client HTTP status",
    streamFailedAfterHeaders:
      "HTTP response headers were sent, then the stream failed; HTTP 200 does not mean generation finished.",
    gatewayErrorBody: "Gateway error details",
    resetReason: "Reset reason",
    requestType: "Request type",
    status200: "200 — Stream failed after headers",
    sort: {
      label: "Sort",
      newest: "Time: Newest",
      oldest: "Time: Oldest",
      statusDesc: "Status: High → Low",
      statusAsc: "Status: Low → High",
      modelAsc: "Model: A → Z",
      modelDesc: "Model: Z → A",
    },
    tabWithCount: "Failed {{count}}",
    countTitle: "{{formatted}} failed requests in this period",
    countTitle_one: "{{formatted}} failed request in this period",
    countTitle_other: "{{formatted}} failed requests in this period",
  },
};

export const USAGE_ERRORS_MESSAGES = {
  zh,
  "zh-TW": zhTW,
  en,
} as const;
