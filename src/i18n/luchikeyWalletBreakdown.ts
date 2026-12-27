/**
 * 钱包页大卡下面的「余额明细」：永久余额、签到赠送、冻结金额、总余额。键都在 `luchikey.walletBreakdown.*` 下。
 * 没登录时钱包页的那块面板（不再画第二张未登录的大卡）也在这里。
 * 三种语言的键要一致（tests/i18n/brand.test.ts 会查）。
 */
type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  walletBreakdown: {
    title: "余额明细",
    permanent: "永久余额",
    permanentHint: "不含签到赠送；签到赠送按站内本金匹配规则与本金协同抵扣",
    permanentHintHybrid: "不含签到赠送；混合模式下需与充值本金按比例匹配使用",
    bonus: "签到赠送",
    bonusExpires: "{{date}} 到期",
    bonusSpendableLocked: "当前可用 {{spendable}} · 待解锁 {{locked}}",
    bonusLockedHint:
      "符合条件的充值本金为 {{principal}}，当前签到赠送仅 {{spendable}} 可用，另有 {{locked}} 需充值本金解锁后方可使用。",
    bonusLockedHintNoPrincipal:
      "受混合额度匹配限制，当前签到赠送仅 {{spendable}} 可用，另有 {{locked}} 需充值本金解锁后方可使用。",
    frozen: "冻结金额",
    frozenHint: "进行中的任务（如批量生图）先冻结，结束后按实际用量结算",
    total: "总余额",
    totalHint: "可用余额加冻结金额",
    signedOut: "登录后查看余额、充值和兑换码",
    signIn: "登录",
  },
  walletMoney: {
    autoCredit: {
      outstanding:
        "当前待自动抵扣信用额 {{amount}}，下次充值或兑换余额将优先抵扣",
      enabledOnly: "已启用信用额自动抵扣（当前无待抵扣欠款）",
      viewLedger: "查看抵扣记录",
    },
    billingStatus: {
      used: "已入账",
      pending: "待处理",
      settled: "已结算",
      active: "生效中",
      expired: "已过期",
      cancelled: "已取消",
      failed: "失败",
    },
    uidPay: {
      subtitle: "交易所 UID 转账",
      binanceHint:
        "提交后在应用内查看币安收款 UID、精确 USDT 金额与收款码，转账后自动到账（也可填回执单号加速核验）。",
      okxHint:
        "提交后在应用内查看欧易收款 UID 与精确 USDT 金额，按精确金额转账后自动匹配到账。",
      exactAmount: "精确转账金额（USDT）",
      receiverUid: "收款 UID",
      reference: "订单参考号",
      amountWarning:
        "请务必按上方精确金额（含小数）向该 UID 转账，金额不符将无法自动入账。",
      scanQr: "使用币安 App 扫码支付",
      openBinanceApp: "在币安 App 中打开",
      claimToggle: "已转账但未自动到账？填写币安订单号核验",
      claimHint:
        "在币安转账详情中复制 6–32 位纯数字订单号，提交后将立即核验入账。",
      claimPlaceholder: "输入 6–32 位币安订单号",
      claimSubmit: "提交核验",
      claimInvalid: "请输入 6–32 位纯数字币安订单号",
      claimSuccess: "已提交核验，订单状态已同步",
      openInConsole: "在网页控制台查看",
      loadingDetails: "正在获取收款 UID 与精确金额…",
    },
    payExtra: {
      rateChip: "充 {{unit}} = 站内 {{usd}}",
      goInvoices: "去开票",
      invoiceShortcut: "自助开票",
      invoiceFooterHint: "充值后需要发票？",
      invoiceFooterAction: "前往自助开票",
      afterSalesLink: "售后工单",
      copyPayLink: "复制付款链接",
      payLinkCopied: "付款链接已复制",
      saveQrPng: "保存二维码",
      qrSaved: "二维码图片已保存",
      qrSaveFailed: "保存二维码失败，请直接扫码或复制链接",
      checkPaidNow: "我已付款，重新核验",
    },
    ordersExtra: {
      searchLabel: "按订单号搜索",
      searchPlaceholder: "搜索订单号或 #ID",
      clearSearch: "清除搜索",
      emptySearch: "没有匹配「{{keyword}}」的订单",
      refundCheckFailed: "退款资格加载失败，已完成订单暂无法发起退款。",
      invoiceStatusCheckFailed:
        "开票状态查询失败，为避免重复退款已暂缓退款按钮，请重试。",
      refundCheckRetry: "重试",
      openUidInConsole: "网页查看 UID",
    },
    shopExtra: {
      copyAllCodes: "复制全部卡密（{{count}}）",
      copiedAllCodes: "已复制全部 {{count}} 条卡密",
      openSmsRedemption: "前往接码激活",
      openRechargeRedemption: "前往充值激活",
      guestOrdersHint:
        "若使用其他邮箱或游客身份下单，可前往商店游客查单页查看。",
      guestOrdersAction: "游客查单",
    },
    redeemExtra: {
      alreadyBySelf: "你已兑换过该兑换码，余额与记录已自动刷新。",
      alreadyBySelfAt: "你已于 {{time}} 兑换过该兑换码，余额与记录已自动刷新。",
      verifiedInHistory: "核实到该兑换码刚刚已成功入账，余额与记录已自动刷新。",
      membershipCardWarn:
        "购买了 ChatGPT / Claude / Grok 会员代充卡密？请勿填在此处，需前往会员代充站使用。",
      membershipCardLink: "前往会员代充站",
    },
  },
};

const zhTW: Messages = {
  walletBreakdown: {
    title: "餘額明細",
    permanent: "永久餘額",
    permanentHint: "不含簽到贈送；簽到贈送依站內本金匹配規則與本金協同抵扣",
    permanentHintHybrid: "不含簽到贈送；混合模式下需與儲值本金按比例匹配使用",
    bonus: "簽到贈送",
    bonusExpires: "{{date}} 到期",
    bonusSpendableLocked: "目前可用 {{spendable}} · 待解鎖 {{locked}}",
    bonusLockedHint:
      "符合條件的儲值本金為 {{principal}}，目前簽到贈送僅 {{spendable}} 可用，另有 {{locked}} 需儲值本金解鎖後方可使用。",
    bonusLockedHintNoPrincipal:
      "受混合額度匹配限制，目前簽到贈送僅 {{spendable}} 可用，另有 {{locked}} 需儲值本金解鎖後方可使用。",
    frozen: "凍結金額",
    frozenHint: "進行中的任務（如批次生圖）先凍結，結束後按實際用量結算",
    total: "總餘額",
    totalHint: "可用餘額加凍結金額",
    signedOut: "登入後查看餘額、儲值和兌換碼",
    signIn: "登入",
  },
  walletMoney: {
    autoCredit: {
      outstanding:
        "目前待自動折抵信用額 {{amount}}，下次儲值或兌換餘額將優先折抵",
      enabledOnly: "已啟用信用額自動折抵（目前無待折抵欠款）",
      viewLedger: "檢視折抵紀錄",
    },
    billingStatus: {
      used: "已入帳",
      pending: "待處理",
      settled: "已結算",
      active: "生效中",
      expired: "已過期",
      cancelled: "已取消",
      failed: "失敗",
    },
    uidPay: {
      subtitle: "交易所 UID 轉帳",
      binanceHint:
        "送出後在應用程式內檢視幣安收款 UID、精確 USDT 金額與收款碼，轉帳後自動入帳（也可填回執單號加速核驗）。",
      okxHint:
        "送出後在應用程式內檢視歐易收款 UID 與精確 USDT 金額，依精確金額轉帳後自動配對入帳。",
      exactAmount: "精確轉帳金額（USDT）",
      receiverUid: "收款 UID",
      reference: "訂單參考號",
      amountWarning:
        "請務必依上方精確金額（含小數）向該 UID 轉帳，金額不符將無法自動入帳。",
      scanQr: "使用幣安 App 掃碼付款",
      openBinanceApp: "在幣安 App 中開啟",
      claimToggle: "已轉帳但未自動入帳？填寫幣安訂單號核驗",
      claimHint:
        "在幣安轉帳詳情中複製 6–32 位純數字訂單號，送出後將立即核驗入帳。",
      claimPlaceholder: "輸入 6–32 位幣安訂單號",
      claimSubmit: "送出核驗",
      claimInvalid: "請輸入 6–32 位純數字幣安訂單號",
      claimSuccess: "已送出核驗，訂單狀態已同步",
      openInConsole: "在網頁控制台檢視",
      loadingDetails: "正在取得收款 UID 與精確金額…",
    },
    payExtra: {
      rateChip: "儲值 {{unit}} = 站內 {{usd}}",
      goInvoices: "去開票",
      invoiceShortcut: "自助開票",
      invoiceFooterHint: "儲值後需要發票？",
      invoiceFooterAction: "前往自助開票",
      afterSalesLink: "售後工單",
      copyPayLink: "複製付款連結",
      payLinkCopied: "付款連結已複製",
      saveQrPng: "儲存 QR 碼",
      qrSaved: "QR 碼圖片已儲存",
      qrSaveFailed: "儲存 QR 碼失敗，請直接掃碼或複製連結",
      checkPaidNow: "我已付款，重新核驗",
    },
    ordersExtra: {
      searchLabel: "依訂單號搜尋",
      searchPlaceholder: "搜尋訂單號或 #ID",
      clearSearch: "清除搜尋",
      emptySearch: "沒有符合「{{keyword}}」的訂單",
      refundCheckFailed: "退款資格載入失敗，已完成訂單暫無法發起退款。",
      invoiceStatusCheckFailed:
        "開票狀態查詢失敗，為避免重複退款已暫緩退款按鈕，請重試。",
      refundCheckRetry: "重試",
      openUidInConsole: "網頁檢視 UID",
    },
    shopExtra: {
      copyAllCodes: "複製全部序號（{{count}}）",
      copiedAllCodes: "已複製全部 {{count}} 筆序號",
      openSmsRedemption: "前往接碼啟用",
      openRechargeRedemption: "前往代儲啟用",
      guestOrdersHint:
        "若使用其他信箱或訪客身分下單，可前往商店訪客查單頁查詢。",
      guestOrdersAction: "訪客查單",
    },
    redeemExtra: {
      alreadyBySelf: "你已兌換過該兌換碼，餘額與紀錄已自動重新整理。",
      alreadyBySelfAt:
        "你已於 {{time}} 兌換過該兌換碼，餘額與紀錄已自動重新整理。",
      verifiedInHistory:
        "核實到該兌換碼剛剛已成功入帳，餘額與紀錄已自動重新整理。",
      membershipCardWarn:
        "購買了 ChatGPT / Claude / Grok 會員代儲序號？請勿填在此處，需前往會員代儲站使用。",
      membershipCardLink: "前往會員代儲站",
    },
  },
};

const en: Messages = {
  walletBreakdown: {
    title: "Balance details",
    permanent: "Permanent balance",
    permanentHint:
      "Excludes check-in bonus, which is matched with qualifying principal under the hybrid policy",
    permanentHintHybrid:
      "Excludes check-in bonus; hybrid mode matches check-in credit against principal",
    bonus: "Check-in bonus",
    bonusExpires: "Expires {{date}}",
    bonusSpendableLocked: "Spendable {{spendable}} · Locked {{locked}}",
    bonusLockedHint:
      "Qualifying principal is {{principal}}. Only {{spendable}} of your check-in bonus is spendable now; top up principal to unlock the remaining {{locked}}.",
    bonusLockedHintNoPrincipal:
      "Under hybrid matching, only {{spendable}} of your check-in bonus is spendable now; top up principal to unlock the remaining {{locked}}.",
    frozen: "Frozen",
    frozenHint:
      "Held while a task (such as batch image generation) runs, then settled at actual usage",
    total: "Total balance",
    totalHint: "Available balance plus frozen amount",
    signedOut: "Sign in to see your balance, top up and redeem codes",
    signIn: "Sign in",
  },
  walletMoney: {
    autoCredit: {
      outstanding:
        "Outstanding auto-credit {{amount}} will be deducted first on your next top-up or code redemption",
      enabledOnly: "Auto-credit enabled (no outstanding balance due)",
      viewLedger: "View ledger",
    },
    billingStatus: {
      used: "Credited",
      pending: "Pending",
      settled: "Settled",
      active: "Active",
      expired: "Expired",
      cancelled: "Cancelled",
      failed: "Failed",
    },
    uidPay: {
      subtitle: "Exchange UID transfer",
      binanceHint:
        "Shows the Binance receiver UID, exact USDT amount, and receive QR inside the app. Credits automatically (or submit your Binance order ID to verify).",
      okxHint:
        "Shows the OKX receiver UID and exact USDT amount inside the app. Transfer the exact amount to credit automatically.",
      exactAmount: "Exact transfer amount (USDT)",
      receiverUid: "Receiver UID",
      reference: "Order reference",
      amountWarning:
        "Transfer the exact amount shown above (including decimals) to this UID; mismatched amounts will not auto-credit.",
      scanQr: "Scan with the Binance app",
      openBinanceApp: "Open in Binance app",
      claimToggle: "Already transferred? Submit Binance order ID",
      claimHint:
        "Copy the 6–32 digit Binance order ID from your transfer receipt to verify immediately.",
      claimPlaceholder: "Enter 6–32 digit Binance order ID",
      claimSubmit: "Verify receipt",
      claimInvalid: "Enter a 6–32 digit numeric Binance order ID",
      claimSuccess: "Receipt verified and order status synced",
      openInConsole: "Open in web console",
      loadingDetails: "Loading receiver UID and exact amount…",
    },
    payExtra: {
      rateChip: "{{unit}} = {{usd}} credit",
      goInvoices: "Request invoice",
      invoiceShortcut: "Invoices",
      invoiceFooterHint: "Need an invoice after topping up?",
      invoiceFooterAction: "Self-service invoicing",
      afterSalesLink: "Support ticket",
      copyPayLink: "Copy payment link",
      payLinkCopied: "Payment link copied",
      saveQrPng: "Save QR PNG",
      qrSaved: "QR code image saved",
      qrSaveFailed: "Could not save QR image. Scan directly or copy the link.",
      checkPaidNow: "I've paid, check again",
    },
    ordersExtra: {
      searchLabel: "Search by order number",
      searchPlaceholder: "Order no. or #ID",
      clearSearch: "Clear search",
      emptySearch: "No orders match “{{keyword}}”",
      refundCheckFailed:
        "Could not load refund eligibility. Self-service refund is temporarily hidden.",
      invoiceStatusCheckFailed:
        "Could not verify invoice status. Self-service refund is paused to prevent duplicate refunds; please retry.",
      refundCheckRetry: "Retry",
      openUidInConsole: "View UID on web",
    },
    shopExtra: {
      copyAllCodes: "Copy all codes ({{count}})",
      copiedAllCodes: "Copied all {{count}} codes",
      openSmsRedemption: "Open SMS activation",
      openRechargeRedemption: "Open recharge activation",
      guestOrdersHint:
        "Ordered as a guest or with a different email? Check the shop guest order lookup.",
      guestOrdersAction: "Guest orders",
    },
    redeemExtra: {
      alreadyBySelf:
        "You already redeemed this code. Your balance and history have been refreshed.",
      alreadyBySelfAt:
        "You already redeemed this code at {{time}}. Your balance and history have been refreshed.",
      verifiedInHistory:
        "Verified in your redeem history — this code was just credited and your balance has been refreshed.",
      membershipCardWarn:
        "Bought a ChatGPT / Claude / Grok membership recharge card? Do not paste it here — redeem it on the membership recharge site.",
      membershipCardLink: "Open membership recharge",
    },
  },
};

export const WALLET_BREAKDOWN_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
