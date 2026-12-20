/**
 * LuchiKey 客户端（第 3 批）：邀请返利、兑换记录、会员代充的文案，并进 `luchikey.*`。
 * 三种语言的键和占位符必须一致（`tests/i18n/brand.test.ts` 检查）。
 *
 * 返利只能转入账户余额，用户这边不能提现：文案里一律写「转入余额」，不写「提现」。
 */

type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  affiliate: {
    title: "邀请返利",
    subtitle: "朋友用你的链接注册、充值后，你能得到返利，可以转入余额",
    inviteTitle: "邀请码和邀请链接",
    code: "我的邀请码",
    link: "邀请链接",
    copy: "复制",
    copyCode: "复制邀请码",
    copyLink: "复制邀请链接",
    copyShare: "复制分享文案",
    codeCopied: "邀请码已复制",
    linkCopied: "邀请链接已复制",
    shareCopied: "分享文案已复制，发给朋友吧",
    copyFailed: "没复制上，请手动选中后复制",
    // 链接放在最后一行：聊天软件认链接时不会把后面的字也算进去
    shareText:
      "推荐你用 LuchiKey 中转站，Claude Code、Codex、Gemini CLI 都能直接用。用我的邀请链接注册，你充值后我能得到 {{rate}} 的返利，谢谢支持！\n{{link}}",
    qrLabel: "邀请链接的二维码",
    qrHint: "手机扫码打开",
    noCode: "还没拿到邀请码，请稍后重试",
    rate: "返利比例",
    invited: "已邀请",
    available: "可转入余额",
    frozen: "冻结中",
    frozenHint: "冻结期结束后自动变成可转",
    lifetime: "累计返利",
    transfer: "转入余额",
    transferTitle: "转入余额",
    transferConfirm: "把 {{amount}} 全部转入余额？转入后不能撤回",
    transferConfirmButton: "确认转入",
    transferCancel: "先不转",
    transferred: "已转入余额 {{amount}}",
    transferFailed: "转入失败：{{error}}",
    quotaEmpty: "现在没有可转入的额度",
    quotaEmptyFrozen:
      "现在没有可转入的额度；冻结中的 {{amount}} 冻结期过后可以转",
    howTitle: "怎么得到返利",
    how1: "把邀请码或邀请链接发给朋友，朋友用它注册 LuchiKey 账号。",
    how2: "朋友每次充值后，你能得到充值金额 {{rate}} 的返利。",
    how3: "返利先记在「可转入余额」里，点「转入余额」就会全部转进账户余额，可以直接用来调用模型。",
    howFrozen: "新得到的返利要先冻结一段时间，冻结期结束后自动变成可转入。",
    inviteesTitle: "邀请到的朋友",
    inviteesLimit: "最多列出最近 {{limit}} 位",
    inviteesEmpty: "还没有朋友用你的邀请链接注册，把链接发给朋友试试吧。",
    joinedOn: "{{date}} 注册",
    inviteeRebate: "返利 {{amount}}",
    inviteeCapReached: "已达上限",
    unlockTitle: "好友注册奖励解锁进度（需累计充值满 {{target}}）",
    unlockMet: "已解锁",
    unlockGap: "还差 {{gap}}",
    unlockProgressAria: "已累计充值 {{paid}}，目标 {{target}}",
    unlockSummary: "当前已累计充值 {{paid}} / {{target}}",
    inviteeRewardsTitle: "好友注册专属奖励",
    inviteeSignupBalanceUnlimited: "受邀好友注册即赠 {{amount}} 体验余额",
    inviteeSignupBalanceLimited:
      "前 {{limit}} 位受邀好友注册各赠 {{amount}}（剩余 {{remaining}} 个名额）",
    inviteeSignupBalanceExhausted:
      "前 {{limit}} 位受邀好友注册各赠 {{amount}}（名额已满）",
    inviteeCouponFixed:
      "受邀注册赠满 {{min}} 减 {{value}} 充值券（{{days}} 天有效）",
    inviteeCouponPercent:
      "受邀注册赠满 {{min}} 立减 {{percent}} 充值券（{{days}} 天有效）",
    inviteeCouponPercentWithCap:
      "受邀注册赠满 {{min}} 立减 {{percent}} 充值券（最多减 {{max}}，{{days}} 天有效）",
    inviteeCouponBonus:
      "受邀注册赠满 {{min}} 加赠 {{percent}} 充值券（{{days}} 天有效）",
    howPerInviteeCap:
      "每位受邀好友累计返利上限为 {{cap}}，达到上限后不再继续累计。",
    howThresholdMet:
      "你累计充值已满 {{target}}，新邀请的好友可领取注册奖励（你自己的充值返利无此门槛）。",
    howThresholdGap:
      "邀请人累计充值满 {{target}} 后，新邀请的好友才可领取注册奖励（当前已充 {{paid}}，还差 {{gap}}）；你自己的充值返利无此门槛。",
    howThresholdGeneral:
      "邀请人累计充值满 {{target}} 后，新邀请的好友才可领取注册奖励；你自己的充值返利无此门槛。",
    loadFailed: "邀请返利没加载出来：{{error}}",
  },
  redeemHistory: {
    title: "兑换记录",
    total: "共 {{total}} 条",
    empty: "还没有兑换记录。在上面输入兑换码兑换后，记录会出现在这里。",
    loadFailed: "兑换记录没加载出来：{{error}}",
    more: "加载更多",
    // 订阅天数：传 count，i18next 按界面语言的复数规则挑 days_one / days_other（中文只用到
    // _other，_one 是为了三种语言的键一致）。不带后缀的 days 是找不到对应复数形式时用的
    // （比如用英文这份的俄语有 few / many），代码里 t() 写的也是这个键名（tests/config/localeParity）
    days: "{{count}} 天",
    days_one: "{{count}} 天",
    days_other: "{{count}} 天",
    notes: "备注：{{notes}}",
    copyCode: "复制兑换码 {{code}}",
    codeCopied: "兑换码已复制",
    copyFailed: "没复制上，请稍后再试",
    types: {
      balance: "余额",
      concurrency: "并发",
      subscription: "订阅",
      invitation: "邀请码",
      affiliate_balance: "返利转入",
      admin_balance: "管理员调整余额",
      admin_concurrency: "管理员调整并发",
    },
  },
  shop: {
    hint: "已有兑换码？在上面兑换",
    openFailed: "商店没打开，请在浏览器里打开 {{url}}",
  },
};

const zhTW: Messages = {
  affiliate: {
    title: "邀請返利",
    subtitle: "朋友用你的連結註冊、儲值後，你能拿到返利，可以轉入餘額",
    inviteTitle: "邀請碼和邀請連結",
    code: "我的邀請碼",
    link: "邀請連結",
    copy: "複製",
    copyCode: "複製邀請碼",
    copyLink: "複製邀請連結",
    copyShare: "複製分享文案",
    codeCopied: "邀請碼已複製",
    linkCopied: "邀請連結已複製",
    shareCopied: "分享文案已複製，傳給朋友吧",
    copyFailed: "沒有複製成功，請手動選取後複製",
    shareText:
      "推薦你用 LuchiKey 中轉站，Claude Code、Codex、Gemini CLI 都能直接用。用我的邀請連結註冊，你儲值後我能拿到 {{rate}} 的返利，謝謝支持！\n{{link}}",
    qrLabel: "邀請連結的 QR 碼",
    qrHint: "用手機掃碼開啟",
    noCode: "還沒拿到邀請碼，請稍後再試",
    rate: "返利比例",
    invited: "已邀請",
    available: "可轉入餘額",
    frozen: "凍結中",
    frozenHint: "凍結期結束後自動變成可轉",
    lifetime: "累計返利",
    transfer: "轉入餘額",
    transferTitle: "轉入餘額",
    transferConfirm: "把 {{amount}} 全部轉入餘額？轉入後不能撤回",
    transferConfirmButton: "確認轉入",
    transferCancel: "先不轉",
    transferred: "已轉入餘額 {{amount}}",
    transferFailed: "轉入失敗：{{error}}",
    quotaEmpty: "現在沒有可轉入的額度",
    quotaEmptyFrozen:
      "現在沒有可轉入的額度；凍結中的 {{amount}} 凍結期過後可以轉",
    howTitle: "怎麼拿到返利",
    how1: "把邀請碼或邀請連結傳給朋友，朋友用它註冊 LuchiKey 帳號。",
    how2: "朋友每次儲值後，你能拿到儲值金額 {{rate}} 的返利。",
    how3: "返利先記在「可轉入餘額」裡，點「轉入餘額」就會全部轉進帳戶餘額，可以直接用來呼叫模型。",
    howFrozen: "新拿到的返利要先凍結一段時間，凍結期結束後自動變成可轉入。",
    inviteesTitle: "邀請到的朋友",
    inviteesLimit: "最多列出最近 {{limit}} 位",
    inviteesEmpty: "還沒有朋友用你的邀請連結註冊，把連結傳給朋友試試吧。",
    joinedOn: "{{date}} 註冊",
    inviteeRebate: "返利 {{amount}}",
    inviteeCapReached: "已達上限",
    unlockTitle: "好友註冊獎勵解鎖進度（需累計儲值滿 {{target}}）",
    unlockMet: "已解鎖",
    unlockGap: "還差 {{gap}}",
    unlockProgressAria: "已累計儲值 {{paid}}，目標 {{target}}",
    unlockSummary: "目前已累計儲值 {{paid}} / {{target}}",
    inviteeRewardsTitle: "好友註冊專屬獎勵",
    inviteeSignupBalanceUnlimited: "受邀好友註冊即贈 {{amount}} 體驗餘額",
    inviteeSignupBalanceLimited:
      "前 {{limit}} 位受邀好友註冊各贈 {{amount}}（剩餘 {{remaining}} 個名額）",
    inviteeSignupBalanceExhausted:
      "前 {{limit}} 位受邀好友註冊各贈 {{amount}}（名額已滿）",
    inviteeCouponFixed:
      "受邀註冊贈滿 {{min}} 減 {{value}} 儲值券（{{days}} 天有效）",
    inviteeCouponPercent:
      "受邀註冊贈滿 {{min}} 現折 {{percent}} 儲值券（{{days}} 天有效）",
    inviteeCouponPercentWithCap:
      "受邀註冊贈滿 {{min}} 現折 {{percent}} 儲值券（最多折 {{max}}，{{days}} 天有效）",
    inviteeCouponBonus:
      "受邀註冊贈滿 {{min}} 加贈 {{percent}} 儲值券（{{days}} 天有效）",
    howPerInviteeCap:
      "每位受邀好友累計返利上限為 {{cap}}，達到上限後不再繼續累計。",
    howThresholdMet:
      "你累計儲值已滿 {{target}}，新邀請的好友可領取註冊獎勵（你自己的儲值返利無此門檻）。",
    howThresholdGap:
      "邀請人累計儲值滿 {{target}} 後，新邀請的好友才可領取註冊獎勵（目前已儲值 {{paid}}，還差 {{gap}}）；你自己的儲值返利無此門檻。",
    howThresholdGeneral:
      "邀請人累計儲值滿 {{target}} 後，新邀請的好友才可領取註冊獎勵；你自己的儲值返利無此門檻。",
    loadFailed: "邀請返利沒有載入：{{error}}",
  },
  redeemHistory: {
    title: "兌換紀錄",
    total: "共 {{total}} 筆",
    empty: "還沒有兌換紀錄。在上方輸入兌換碼兌換後，紀錄會出現在這裡。",
    loadFailed: "兌換紀錄沒有載入：{{error}}",
    more: "載入更多",
    days: "{{count}} 天",
    days_one: "{{count}} 天",
    days_other: "{{count}} 天",
    notes: "備註：{{notes}}",
    copyCode: "複製兌換碼 {{code}}",
    codeCopied: "兌換碼已複製",
    copyFailed: "沒有複製成功，請稍後再試",
    types: {
      balance: "餘額",
      concurrency: "並行",
      subscription: "訂閱",
      invitation: "邀請碼",
      affiliate_balance: "返利轉入",
      admin_balance: "管理員調整餘額",
      admin_concurrency: "管理員調整並行",
    },
  },
  shop: {
    hint: "已有兌換碼？在上方兌換",
    openFailed: "商店沒有開啟，請在瀏覽器裡開啟 {{url}}",
  },
};

const en: Messages = {
  affiliate: {
    title: "Referrals",
    subtitle:
      "Friends who sign up with your link earn you a rebate on every top-up",
    inviteTitle: "Invite code and link",
    code: "My invite code",
    link: "Invite link",
    copy: "Copy",
    copyCode: "Copy invite code",
    copyLink: "Copy invite link",
    copyShare: "Copy share message",
    codeCopied: "Invite code copied",
    linkCopied: "Invite link copied",
    shareCopied: "Share message copied. Send it to a friend",
    copyFailed: "Could not copy. Select the text and copy it yourself",
    shareText:
      "Try the LuchiKey relay: Claude Code, Codex and Gemini CLI all work with one account. Sign up with my invite link and I get a {{rate}} rebate when you top up. Thanks!\n{{link}}",
    qrLabel: "QR code of the invite link",
    qrHint: "Scan with your phone",
    noCode: "The invite code is not ready yet. Try again later",
    rate: "Rebate rate",
    invited: "Invited",
    available: "Available to move",
    frozen: "Frozen",
    frozenHint: "Becomes movable when the freeze period ends",
    lifetime: "Total earned",
    transfer: "Move to balance",
    transferTitle: "Move to balance",
    transferConfirm:
      "Move all {{amount}} to your balance? This cannot be undone",
    transferConfirmButton: "Move it",
    transferCancel: "Not now",
    transferred: "Moved {{amount}} to your balance",
    transferFailed: "Could not move it: {{error}}",
    quotaEmpty: "Nothing to move right now",
    quotaEmptyFrozen:
      "Nothing to move yet; {{amount}} on hold becomes available after the hold period",
    howTitle: "How it works",
    how1: "Send your invite code or link to a friend, who signs up for LuchiKey with it.",
    how2: "Each time they top up, you get a rebate of {{rate}} of the amount.",
    how3: "Rebates collect under “Available to move”. Click “Move to balance” to move all of it into your balance and spend it on models.",
    howFrozen:
      "New rebates are frozen for a while first and become movable when the freeze period ends.",
    inviteesTitle: "Friends you invited",
    inviteesLimit: "Showing up to the latest {{limit}}",
    inviteesEmpty:
      "No one has signed up with your link yet. Send it to a friend.",
    joinedOn: "Joined {{date}}",
    inviteeRebate: "Rebate {{amount}}",
    inviteeCapReached: "Cap reached",
    unlockTitle:
      "Friend sign-up bonus unlock ({{target}} total top-ups)",
    unlockMet: "Unlocked",
    unlockGap: "{{gap}} more to unlock",
    unlockProgressAria: "{{paid}} topped up out of {{target}} goal",
    unlockSummary: "Total topped up: {{paid}} / {{target}}",
    inviteeRewardsTitle: "Sign-up perks for invited friends",
    inviteeSignupBalanceUnlimited:
      "Invited friends get {{amount}} welcome credit upon sign-up",
    inviteeSignupBalanceLimited:
      "First {{limit}} invited friends each get {{amount}} ({{remaining}} slots left)",
    inviteeSignupBalanceExhausted:
      "First {{limit}} invited friends each get {{amount}} (all slots claimed)",
    inviteeCouponFixed:
      "Welcome coupon: {{value}} off orders of {{min}}+ (valid {{days}}d)",
    inviteeCouponPercent:
      "Welcome coupon: {{percent}} off orders of {{min}}+ (valid {{days}}d)",
    inviteeCouponPercentWithCap:
      "Welcome coupon: {{percent}} off orders of {{min}}+ (up to {{max}}, valid {{days}}d)",
    inviteeCouponBonus:
      "Welcome coupon: +{{percent}} bonus on orders of {{min}}+ (valid {{days}}d)",
    howPerInviteeCap: "Rebates are capped at {{cap}} per invited friend.",
    howThresholdMet:
      "You have reached {{target}} in total top-ups, so new invited friends can claim sign-up bonuses (your own referral rebates have no threshold).",
    howThresholdGap:
      "Once your total top-ups reach {{target}}, newly invited friends can claim sign-up bonuses ({{paid}} done, {{gap}} remaining). Your own referral rebates have no threshold.",
    howThresholdGeneral:
      "Once an inviter reaches {{target}} in total top-ups, newly invited friends can claim sign-up bonuses. Inviter rebates have no threshold.",
    loadFailed: "Referrals did not load: {{error}}",
  },
  redeemHistory: {
    title: "Redeem history",
    total: "{{total}} in total",
    empty: "No redeemed codes yet. Codes you redeem above show up here.",
    loadFailed: "Redeem history did not load: {{error}}",
    more: "Load more",
    days: "{{count}} days",
    days_one: "{{count}} day",
    days_other: "{{count}} days",
    notes: "Note: {{notes}}",
    copyCode: "Copy code {{code}}",
    codeCopied: "Code copied",
    copyFailed: "Could not copy. Try again later",
    types: {
      balance: "Balance",
      concurrency: "Concurrency",
      subscription: "Subscription",
      invitation: "Invitation code",
      affiliate_balance: "Referral rebate moved in",
      admin_balance: "Balance adjusted by admin",
      admin_concurrency: "Concurrency adjusted by admin",
    },
  },
  shop: {
    hint: "Have a code? Redeem it above",
    openFailed: "Could not open the shop. Open {{url}} in your browser",
  },
};

export const AFFILIATE_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
