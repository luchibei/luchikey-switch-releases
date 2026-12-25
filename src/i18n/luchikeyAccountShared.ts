/**
 * LuchiKey 客户端（第 4 批）：账号与安全页的公共文案——页头、「发送验证码」按钮、网关原因码的提示
 * （`src/lib/luchikey/relayErrors.ts` 的 `REASON_KEYS` 指过来），并进 `luchikey.*`。
 * 三种语言的键和占位符必须一致（`tests/i18n/brand.test.ts` 检查）。
 *
 * 注意：`luchikey.account.*` 早就有了（控制台窗口、旧的账号页），这一页用 `accountPage`。
 */

type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  accountPage: {
    title: "账号与安全",
    subtitle: "资料、密码、登录邮箱、两步验证和余额提醒，都在这里改",
    jumpLabel: "本页目录",
    jump: {
      profile: "个人资料",
      security: "登录与安全",
      mcp: "MCP 授权",
      notify: "余额提醒",
      qqbot: "QQ 绑定",
      records: "安全记录",
      sessions: "退出所有设备",
    },
    loading: "正在读取账号资料…",
    loadFailed: "没读到账号资料：{{reason}}",
    retry: "重试",
    signedOut: "登录后可以在这里改资料、密码、登录邮箱和两步验证。",
    securityTitle: "登录与安全",
    securityHint: "密码、登录邮箱、两步验证和通行密钥",
    autoCredit: {
      title: "自动信用额度",
      hint: "余额不足时自动垫付并在下次充值后自动抵扣",
      enabled: "已启用自动抵扣",
      disabled: "未启用自动抵扣",
      outstanding: "当前待抵扣 {{amount}}",
      noOutstanding: "当前无待抵扣欠款",
      showDetails: "查看记录",
      hideDetails: "收起记录",
      repayTopUp: "去充值抵扣",
      statusPending: "待抵扣",
      statusSettled: "已抵扣",
      settledAt: "抵扣于 {{time}}",
      loadMore: "加载更多",
      loadMoreFailed: "加载更多信用额度记录失败：{{reason}}",
      emptyEntries: "暂无自动信用额度抵扣记录",
    },
  },
  code: {
    send: "发送验证码",
    resend: "重新发送",
    resendIn: "{{n}} 秒后重发",
  },
  accountErrors: {
    passwordIncorrect: "密码不对",
    passwordRequired: "请输入当前密码",
    passwordTooShort: "密码至少要 6 个字符",
    emailExists:
      "这个邮箱已经被别的账号用了（加 + 后缀的写法，以及 Gmail 里加点的写法都算同一个邮箱）",
    emailReserved: "这个邮箱不能用，请换一个",
    emailBlocked: "这个邮箱被站点限制使用，请换一个",
    emailSuffixNotAllowed: "站点只允许指定后缀的邮箱，请换一个",
    invalidEmail: "邮箱格式不对",
    invalidVerifyCode: "验证码不对或已过期",
    verifyCodeMaxAttempts: "验证码输错次数太多，请重新发送一个",
    verifyCodeRequired: "请先发送并填写邮箱验证码",
    verifyCodeTooFrequent: "验证码发得太频繁，请过 60 秒再试",
    notifyCodeUserLimit: "验证码发得太多了（10 分钟内最多 5 次），请稍后再试",
    tooManyNotifyEmails: "通知邮箱最多 3 个",
    emailNotFound: "列表里没有这个邮箱，可能已经被移除了",
    totpInvalidCode: "动态码不对，请输入验证器上最新的 6 位数",
    totpSetupExpired: "这次设置已经过期，请重新开始",
    totpAlreadyEnabled: "两步验证已经开着了",
    totpNotEnabled: "站点没有开放两步验证",
    totpNotSetup: "两步验证还没有开启",
    totpCacheUnavailable: "两步验证服务暂时不可用，请稍后再试",
    totpVerifyError: "两步验证校验失败，请稍后重试",
    identityUnbindLastMethod: "不能解绑唯一的登录方式，请先绑定其他方式",
    emailBindingRequired: "请先绑定登录邮箱后再继续操作",
    emailVerifyNotEnabled: "站点没开邮件验证，请改用当前密码验证",
    passkeyDisabled: "站点没有开放通行密钥",
    passkeyNotFound: "找不到这个通行密钥，可能已经被删除了",
    avatarInvalid: "头像格式不对，请换一张图片",
    avatarTooLarge: "头像图片太大了，请换一张小一点的",
    avatarNotImage: "选的文件不是图片",
    registrationDisabled: "站点暂时不开放注册",
    emailAliasNotAllowed:
      "不能用带 + 后缀的邮箱或 Gmail 加点的写法注册，请用原来的邮箱",
    emailDisposableNotAllowed: "不支持使用临时或一次性邮箱，请换用常用邮箱",
    emailDomainLimit: "这个邮箱域名注册的账号太多了，请换一个邮箱",
    registrationIpLimit: "这个网络已经注册过两个账号了，不能再注册",
    registrationSubnetBlocked: "当前网络段已被限制注册，请更换网络或联系客服",
    registrationSubnetLimit: "当前网络段注册账号已达上限，请稍后再试或更换网络",
    verifyCodeSubnetLimit: "当前网络段获取验证码过于频繁，请稍后再试",
    adminEmailCodeLoginDisabled:
      "管理员账号不支持邮箱验证码登录，请使用密码登录",
    invitationRequired: "注册需要邀请码",
    invitationInvalid: "邀请码不对或已经用过了",
    invalidResetToken:
      "重设链接无效或已过期（30 分钟内有效，只有最新的一封能用），请重新发送",
    passwordResetDisabled: "站点没开放找回密码，请联系客服",
    captchaNotConfigured:
      "站点的人机验证配置有问题，暂时无法完成这项操作，请联系客服",
    emailNotConfigured: "站点暂时发不了邮件，请稍后再试或联系客服",
  },
};

const zhTW: Messages = {
  accountPage: {
    title: "帳號與安全",
    subtitle: "資料、密碼、登入信箱、兩步驟驗證和餘額提醒，都在這裡改",
    jumpLabel: "本頁目錄",
    jump: {
      profile: "個人資料",
      security: "登入與安全",
      mcp: "MCP 授權",
      notify: "餘額提醒",
      qqbot: "QQ 綁定",
      records: "安全紀錄",
      sessions: "登出所有裝置",
    },
    loading: "正在讀取帳號資料…",
    loadFailed: "沒讀到帳號資料：{{reason}}",
    retry: "重試",
    signedOut: "登入後可以在這裡改資料、密碼、登入信箱和兩步驟驗證。",
    securityTitle: "登入與安全",
    securityHint: "密碼、登入信箱、兩步驟驗證和通行金鑰",
    autoCredit: {
      title: "自動信用額度",
      hint: "餘額不足時自動墊付並在下次儲值後自動抵扣",
      enabled: "已啟用自動抵扣",
      disabled: "未啟用自動抵扣",
      outstanding: "目前待抵扣 {{amount}}",
      noOutstanding: "目前無待抵扣欠款",
      showDetails: "查看紀錄",
      hideDetails: "收合紀錄",
      repayTopUp: "去儲值抵扣",
      statusPending: "待抵扣",
      statusSettled: "已抵扣",
      settledAt: "抵扣於 {{time}}",
      loadMore: "載入更多",
      loadMoreFailed: "載入更多信用額度紀錄失敗：{{reason}}",
      emptyEntries: "暫無自動信用額度抵扣紀錄",
    },
  },
  code: {
    send: "傳送驗證碼",
    resend: "重新傳送",
    resendIn: "{{n}} 秒後重傳",
  },
  accountErrors: {
    passwordIncorrect: "密碼不對",
    passwordRequired: "請輸入目前的密碼",
    passwordTooShort: "密碼至少要 6 個字元",
    emailExists:
      "這個信箱已經被別的帳號用了（加 + 後綴的寫法，以及 Gmail 裡加點的寫法都算同一個信箱）",
    emailReserved: "這個信箱不能用，請換一個",
    emailBlocked: "這個信箱被網站限制使用，請換一個",
    emailSuffixNotAllowed: "網站只允許指定後綴的信箱，請換一個",
    invalidEmail: "信箱格式不對",
    invalidVerifyCode: "驗證碼不對或已過期",
    verifyCodeMaxAttempts: "驗證碼輸錯次數太多，請重新傳送一個",
    verifyCodeRequired: "請先傳送並填寫信箱驗證碼",
    verifyCodeTooFrequent: "驗證碼傳得太頻繁，請過 60 秒再試",
    notifyCodeUserLimit: "驗證碼傳得太多了（10 分鐘內最多 5 次），請稍後再試",
    tooManyNotifyEmails: "通知信箱最多 3 個",
    emailNotFound: "清單裡沒有這個信箱，可能已經被移除了",
    totpInvalidCode: "動態碼不對，請輸入驗證器上最新的 6 位數",
    totpSetupExpired: "這次設定已經過期，請重新開始",
    totpAlreadyEnabled: "兩步驟驗證已經開著了",
    totpNotEnabled: "網站沒有開放兩步驟驗證",
    totpNotSetup: "兩步驟驗證還沒有開啟",
    totpCacheUnavailable: "兩步驟驗證服務暫時不可用，請稍後再試",
    totpVerifyError: "兩步驟驗證校驗失敗，請稍後重試",
    identityUnbindLastMethod: "不能解除綁定唯一的登入方式，請先綁定其他方式",
    emailBindingRequired: "請先綁定登入信箱後再繼續操作",
    emailVerifyNotEnabled: "網站沒開信箱驗證，請改用目前的密碼驗證",
    passkeyDisabled: "網站沒有開放通行密鑰",
    passkeyNotFound: "找不到這個通行密鑰，可能已經被刪除了",
    avatarInvalid: "頭像格式不對，請換一張圖片",
    avatarTooLarge: "頭像圖片太大了，請換一張小一點的",
    avatarNotImage: "選的檔案不是圖片",
    registrationDisabled: "網站暫時不開放註冊",
    emailAliasNotAllowed:
      "不能用帶 + 後綴的信箱或 Gmail 加點的寫法註冊，請用原來的信箱",
    emailDisposableNotAllowed: "不支援使用臨時或一次性信箱，請改用常用信箱",
    emailDomainLimit: "這個信箱網域註冊的帳號太多了，請換一個信箱",
    registrationIpLimit: "這個網路已經註冊過兩個帳號了，不能再註冊",
    registrationSubnetBlocked: "目前網段已被限制註冊，請更換網路或聯絡客服",
    registrationSubnetLimit: "目前網段註冊帳號已達上限，請稍後再試或更換網路",
    verifyCodeSubnetLimit: "目前網段取得驗證碼過於頻繁，請稍後再試",
    adminEmailCodeLoginDisabled:
      "管理員帳號不支援信箱驗證碼登入，請使用密碼登入",
    invitationRequired: "註冊需要邀請碼",
    invitationInvalid: "邀請碼不對或已經用過了",
    invalidResetToken:
      "重設連結無效或已過期（30 分鐘內有效，只有最新的一封能用），請重新傳送",
    passwordResetDisabled: "網站沒開放找回密碼，請聯絡客服",
    captchaNotConfigured:
      "網站的人機驗證設定有問題，暫時無法完成這項操作，請聯絡客服",
    emailNotConfigured: "網站暫時寄不了信，請稍後再試或聯絡客服",
  },
};

const en: Messages = {
  accountPage: {
    title: "Account & security",
    subtitle: "Your profile, sign-in, two-step verification and alerts",
    jumpLabel: "On this page",
    jump: {
      profile: "Profile",
      security: "Sign-in & security",
      mcp: "MCP access",
      notify: "Balance alerts",
      qqbot: "QQ binding",
      records: "Security records",
      sessions: "Sign out everywhere",
    },
    loading: "Loading your account…",
    loadFailed: "Could not load your account: {{reason}}",
    retry: "Retry",
    signedOut:
      "Sign in to change your profile, password, sign-in email and two-step verification here.",
    securityTitle: "Sign-in & security",
    securityHint: "Password, sign-in email, two-step verification and passkeys",
    autoCredit: {
      title: "Auto-credit",
      hint: "Covers temporary shortfalls and settles automatically on your next top-up",
      enabled: "Auto-credit active",
      disabled: "Auto-credit inactive",
      outstanding: "Outstanding {{amount}}",
      noOutstanding: "No outstanding balance",
      showDetails: "View history",
      hideDetails: "Hide history",
      repayTopUp: "Top up to settle",
      statusPending: "Pending",
      statusSettled: "Settled",
      settledAt: "Settled {{time}}",
      loadMore: "Load more",
      loadMoreFailed: "Failed to load more auto-credit records: {{reason}}",
      emptyEntries: "No auto-credit records yet",
    },
  },
  code: {
    send: "Send code",
    resend: "Send again",
    resendIn: "Resend in {{n}} s",
  },
  accountErrors: {
    passwordIncorrect: "The password is incorrect",
    passwordRequired: "Enter your current password",
    passwordTooShort: "The password must be at least 6 characters",
    emailExists:
      "This email is already used by another account (+tag variants, and dotted Gmail addresses, count as the same address)",
    emailReserved: "This email cannot be used. Try another one",
    emailBlocked:
      "This email address is not allowed on this site. Try another one",
    emailSuffixNotAllowed:
      "This site only accepts emails from certain domains. Try another one",
    invalidEmail: "The email address is not valid",
    invalidVerifyCode: "The code is wrong or has expired",
    verifyCodeMaxAttempts: "Too many wrong codes. Send a new one",
    verifyCodeRequired: "Send the email code first and enter it",
    verifyCodeTooFrequent: "Codes were sent too often. Wait 60 s and try again",
    notifyCodeUserLimit:
      "Too many codes (at most 5 in 10 minutes). Try again later",
    tooManyNotifyEmails: "You can add at most 3 alert emails",
    emailNotFound: "This email is not in the list. It may have been removed",
    totpInvalidCode:
      "The code is wrong. Enter the latest 6 digits from your authenticator",
    totpSetupExpired: "This setup has expired. Start again",
    totpAlreadyEnabled: "Two-step verification is already on",
    totpNotEnabled: "This site does not offer two-step verification",
    totpNotSetup: "Two-step verification is not on",
    totpCacheUnavailable:
      "Two-step verification is temporarily unavailable. Please try again later.",
    totpVerifyError:
      "Could not verify the two-step code. Please try again later.",
    identityUnbindLastMethod:
      "Cannot unlink your only sign-in method. Link another method first.",
    emailBindingRequired: "Bind a sign-in email before continuing.",
    emailVerifyNotEnabled:
      "This site does not send email codes. Verify with your current password instead",
    passkeyDisabled: "This site does not offer passkeys",
    passkeyNotFound: "This passkey was not found. It may have been deleted",
    avatarInvalid: "This avatar format is not supported. Pick another image",
    avatarTooLarge: "The avatar image is too large. Pick a smaller one",
    avatarNotImage: "The selected file is not an image",
    registrationDisabled: "Sign-up is closed for now",
    emailAliasNotAllowed:
      "Addresses with a +tag, or dotted Gmail aliases, cannot sign up. Use the original address",
    emailDisposableNotAllowed:
      "Disposable or temporary email addresses are not allowed. Use a regular email address.",
    emailDomainLimit:
      "Too many accounts use this email domain. Use another email",
    registrationIpLimit:
      "This network has already signed up two accounts and cannot sign up more",
    registrationSubnetBlocked:
      "Sign-ups from this network range are blocked. Switch networks or contact support.",
    registrationSubnetLimit:
      "This network range has reached the sign-up limit. Try again later or switch networks.",
    verifyCodeSubnetLimit:
      "Too many verification code requests from this network range. Try again later.",
    adminEmailCodeLoginDisabled:
      "Admin accounts cannot sign in with email codes. Use your password instead.",
    invitationRequired: "An invitation code is required to sign up",
    invitationInvalid: "The invitation code is wrong or already used",
    invalidResetToken:
      "The reset link is invalid or has expired (it lasts 30 minutes and only the newest email works). Send a new one",
    passwordResetDisabled:
      "Password reset is not available on this site. Contact support",
    captchaNotConfigured:
      "The site's captcha is misconfigured, so this can't be done right now. Contact support",
    emailNotConfigured:
      "The site cannot send email right now. Try again later or contact support",
  },
};

export const ACCOUNT_SHARED_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
