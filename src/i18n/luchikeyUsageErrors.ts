/**
 * 账户用量「错误请求」列表与详情的扩展文案，并进 `luchikey.usageErrors.*`。
 * 三种语言的键和占位符必须一致（`tests/i18n/brand.test.ts` 检查）。
 */

type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  usageErrors: {
    diagnosis: {
      clientCancelled:
        "请求在完成前已由客户端主动断开或取消（HTTP 499）。排查客户端超时设置或取消操作；此请求不会计费。",
      keyExpired:
        "当前 API Key 已过期。请前往 API Key 管理页延长有效期或重新启用。",
      subscription:
        "当前订阅套餐已到期、停用或额度已耗尽。请前往订阅/钱包页续费或切换至按量计费分组。",
      contentPolicy:
        "请求内容触发了上游内容安全审核策略（content_policy_violation）。请调整提示词后重试。",
      contextLength:
        "请求上下文长度超出了模型最大窗口限制（context_length_exceeded）。请精简对话历史、压缩上下文或换用更大上下文模型。",
      streamRequired:
        "该模型或接口要求开启流式输出（stream: true）。请在客户端配置中启用流式响应后重试。",
      keyQuota:
        "这把 API Key 的个人额度上限已用完（api_key_quota_exhausted）。请前往 API Key 管理页调高或重置额度。",
      upstreamChannelUnavailable:
        "当前上游通道容量暂时不可用（并非你的账户余额不足）。请稍后重试或切换其他可用分组。",
      ipRestriction:
        "当前出口 IP 未在 API Key 的 IP 白名单内（或命中黑名单）。请前往 API Key 设置检查并更新 IP 规则。",
      concurrency:
        "触发了并发请求数上限。请等待现有请求结束后重试，或调高并发配额 / 拆分多把 API Key。",
      unsupported:
        "请求参数或功能不受当前模型/分组支持。请核对接口路径与参数设置。",
      groupRestricted:
        "当前 API Key 无权访问此分组或该分组已禁用。请检查 Key 绑定的分组权限或切换可用分组。",
      groupModel:
        "当前分组不支持该模型，或该模型不在 Key 的允许模型白名单内。请查看模型价格页核对分组支持的模型。",
      thinking:
        "当前分组或模型不支持开启 thinking / reasoning_effort（或传了不支持的 none/xhigh 档位）。请关闭思考参数或切换兼容推理强度的模型。",
      imageGen:
        "当前分组未开启生图能力或客户端附带了 image_gen 工具声明。请改用启用生图的分组，或关闭客户端生图/图像工具特性。",
      balance:
        "当前账号可用余额或分组额度不足，请前往充值 / 兑换或每日签到领取可用额度后再重试。",
      model:
        "请确认传递的是标准模型 Slug（例如 gpt-6.1-sol、claude-sonnet-4-6、gemini-3.8-flash），切勿使用带空格的展示名，可在 /v1/models 或模型广场复制精确 ID。",
      sessionBound:
        "该会话上下文绑定了原上游账号，当前账号暂不可用。请新开对话继续，或在 API Key 设置中切换分组。",
      rateLimit:
        "触发了每分钟请求速率（RPM）或账号并发上限。请稍后重试，或为不同客户端拆分独立 API Key。",
      upstream:
        "上游响应流中途断开或上游容量暂时拥堵。请稍后重试；若是异步生图，请沿用原 client_job_id 恢复查询而非盲目重提。",
      generic:
        "请保留上方的请求 ID，结合错误信息与状态码核对 Key 的分组、模型 ID 及请求参数；需要协助可直接提交工单。",
    },
    status499Badge: "499 客户端断开",
    status499Label: "客户端在响应完成前主动断开连接（不会计费）",
    errorBillingNote: "失败的请求不会产生任何计费扣款。",
    copySafeDiagnostics: "复制脱敏诊断摘要",
    copyFullDiagnostics: "复制完整诊断",
    diagnosticPreview: "查看完整诊断内容",
    diagnosticsCopied: "诊断信息已复制",
    selfHeal: {
      topUp: "去充值",
      manageKey: "管理此 API Key",
      viewPrices: "查看可用模型",
      viewStatus: "查看服务状态",
    },
    exportErrorsButton: "导出报错 CSV",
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
      clientCancelled:
        "請求在完成前已由用戶端主動斷開或取消（HTTP 499）。請檢查用戶端逾時設定或取消操作；此請求不會計費。",
      keyExpired:
        "目前 API Key 已過期。請前往 API Key 管理頁延長有效期限或重新啟用。",
      subscription:
        "目前訂閱方案已到期、停用或額度已耗盡。請前往訂閱／錢包頁續費或切換至按量計費分組。",
      contentPolicy:
        "請求內容觸發了上游內容安全審核政策（content_policy_violation）。請調整提示詞後重試。",
      contextLength:
        "請求上下文長度超出了模型最大視窗限制（context_length_exceeded）。請精簡對話紀錄、壓縮上下文或改用更大上下文模型。",
      streamRequired:
        "該模型或介面要求開啟串流輸出（stream: true）。請在用戶端設定中啟用串流回應後重試。",
      keyQuota:
        "這把 API Key 的個人額度上限已用完（api_key_quota_exhausted）。請前往 API Key 管理頁調高或重設額度。",
      upstreamChannelUnavailable:
        "目前上游通道容量暫時不可用（並非你的帳號餘額不足）。請稍後重試或切換其他可用分組。",
      ipRestriction:
        "目前出口 IP 不在 API Key 的 IP 白名單內（或命中黑名單）。請前往 API Key 設定檢查並更新 IP 規則。",
      concurrency:
        "觸發了併發請求數上限。請等待現有請求結束後重試，或調高併發配額／拆分多把 API Key。",
      unsupported:
        "請求參數或功能不受目前模型／分組支援。請核對介面路徑與參數設定。",
      groupRestricted:
        "目前 API Key 無權存取此分組或該分組已停用。請檢查 Key 綁定的分組權限或切換可用分組。",
      groupModel:
        "目前分組不支援該模型，或該模型不在 Key 的允許模型白名單內。請查看模型價格頁核對分組支援的模型。",
      thinking:
        "目前分組或模型不支援開啟 thinking / reasoning_effort（或傳入了不支援的 none/xhigh 檔位）。請關閉思考參數或切換相容推理強度的模型。",
      imageGen:
        "目前分組未開啟生圖能力或用戶端附帶了 image_gen 工具宣告。請改用啟用生圖的分組，或關閉用戶端生圖/圖像工具特性。",
      balance:
        "目前帳號可用餘額或分組額度不足，請前往儲值 / 兌換或每日簽到領取可用額度後再重試。",
      model:
        "請確認傳遞的是標準模型 Slug（例如 gpt-6.1-sol、claude-sonnet-4-6、gemini-3.8-flash），切勿使用帶空格的顯示名稱，可在 /v1/models 或模型廣場複製精確 ID。",
      sessionBound:
        "此工作階段上下文綁定了原上游帳號，目前帳號暫時不可用。請新開對話繼續，或在 API Key 設定中切換分組。",
      rateLimit:
        "觸發了每分鐘請求速率（RPM）或帳號併發上限。請稍後重試，或為不同用戶端拆分獨立 API Key。",
      upstream:
        "上游回應串流中途斷開或上游容量暫時壅塞。請稍後重試；若為非同步生圖，請沿用原 client_job_id 恢復查詢而非盲目重提。",
      generic:
        "請保留上方的請求 ID，結合錯誤訊息與狀態碼核對 Key 的分組、模型 ID 及請求參數；需要協助可直接提交工單。",
    },
    status499Badge: "499 用戶端斷開",
    status499Label: "用戶端在回應完成前主動斷開連線（不會計費）",
    errorBillingNote: "失敗的請求不會產生任何計費扣款。",
    copySafeDiagnostics: "複製脫敏診斷摘要",
    copyFullDiagnostics: "複製完整診斷",
    diagnosticPreview: "檢視完整診斷內容",
    diagnosticsCopied: "診斷資訊已複製",
    selfHeal: {
      topUp: "前往儲值",
      manageKey: "管理此 API Key",
      viewPrices: "查看可用模型",
      viewStatus: "查看服務狀態",
    },
    exportErrorsButton: "匯出報錯 CSV",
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
      clientCancelled:
        "The client disconnected or cancelled the request before completion (HTTP 499). Check client timeout or cancel settings; this request is not billed.",
      keyExpired:
        "This API Key has expired. Go to API Keys to extend its expiry date or re-enable it.",
      subscription:
        "Your subscription is expired, inactive, or out of quota. Renew in Wallet/Subscriptions or switch to a pay-as-you-go group.",
      contentPolicy:
        "The request triggered an upstream content moderation policy (content_policy_violation). Adjust your prompt and try again.",
      contextLength:
        "The request exceeded the model's maximum context window (context_length_exceeded). Trim conversation history, compact context, or use a larger-context model.",
      streamRequired:
        "This model or endpoint requires streaming (stream: true). Enable streaming in your client configuration and retry.",
      keyQuota:
        "This API Key has reached its spending limit (api_key_quota_exhausted). Increase or reset its limit in API Keys.",
      upstreamChannelUnavailable:
        "Upstream channel capacity is temporarily unavailable (this is not a problem with your account balance). Retry shortly or switch to another group.",
      ipRestriction:
        "Your outbound IP is blocked by this API Key's IP allowlist or denylist. Review the IP rules in API Keys.",
      concurrency:
        "Hit the concurrent request limit. Wait for in-flight requests to finish or split traffic across separate API Keys.",
      unsupported:
        "One or more request parameters or features are not supported by this model or group. Check your endpoint and request payload.",
      groupRestricted:
        "This API Key cannot access the target group, or the group is disabled. Review the key's group permissions or switch groups.",
      groupModel:
        "This model is not enabled in the key's group or allowed-models list. Check Model Pricing for available models.",
      thinking:
        "The current group or model does not support thinking / reasoning_effort (or an unsupported none/xhigh level was sent). Turn off thinking or switch to a compatible model.",
      imageGen:
        "Image generation is not enabled for this group, or the client sent an image_gen tool declaration. Use a group with image generation enabled or turn off the client image tool.",
      balance:
        "Available account balance or group quota is insufficient. Top up, redeem a code, or claim your daily check-in quota and try again.",
      model:
        "Make sure you send a standard model slug (for example gpt-6.1-sol, claude-sonnet-4-6, or gemini-3.8-flash) rather than a display name with spaces. Copy the exact ID from /v1/models or Pricing.",
      sessionBound:
        "This session is bound to an upstream account that is currently unavailable. Start a new conversation or switch groups in the API Key settings.",
      rateLimit:
        "Hit the requests-per-minute (RPM) or account concurrency limit. Wait a moment and retry, or split separate API Keys across clients.",
      upstream:
        "The upstream response stream broke mid-flight or upstream capacity is temporarily congested. Retry shortly; for async image jobs, poll with the original client_job_id instead of resubmitting.",
      generic:
        "Keep the request ID above and check the key's group, model ID, and request parameters against the message and status code; open a ticket if you need help.",
    },
    status499Badge: "499 Client closed",
    status499Label:
      "Client disconnected before the response finished (not billed)",
    errorBillingNote: "Failed requests are never billed.",
    copySafeDiagnostics: "Copy safe summary",
    copyFullDiagnostics: "Copy full diagnostics",
    diagnosticPreview: "Preview full diagnostics",
    diagnosticsCopied: "Diagnostics copied",
    selfHeal: {
      topUp: "Top up",
      manageKey: "Manage API Key",
      viewPrices: "View available models",
      viewStatus: "View service status",
    },
    exportErrorsButton: "Export errors CSV",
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
