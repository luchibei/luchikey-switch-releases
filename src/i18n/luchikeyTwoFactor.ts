/**
 * LuchiKey 客户端（第 4 批）：两步验证的文案——账号页的那一行、开启 / 关闭 / 重新生成恢复码的
 * 对话框、登录时的恢复码，并进 `luchikey.*`（键是 `luchikey.twoFactor.*`）。
 * 登录页 6 位动态码那一步原有的文案还在 `luchikey.login.twoFactor*`，这里只放恢复码新加的。
 * 三种语言的键和占位符必须一致（`tests/i18n/brand.test.ts` 检查）；数字用 `{{n}}`，不用 `{{count}}`。
 */

type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  twoFactor: {
    title: "两步验证",
    statusOn: "已开启",
    statusOff: "未开启",
    enabledOn: "{{date}} 开启",
    codesLeft: "剩余 {{n}} 个恢复码",
    codesNone: "没有可用的恢复码了，建议重新生成",
    hintOff: "开启后，登录时除了密码，还要输入验证器应用上的 6 位动态码",
    featureOff: "站点没有开放两步验证",
    featurePaused: "站点暂时关掉了两步验证，现在登录不用输入动态码",
    staysSignedIn:
      "开启或关闭两步验证都不会让本应用退出登录，下次登录时按新的设置来。",
    loading: "正在读取两步验证的状态…",
    loadFailed: "没读到两步验证的状态：{{reason}}",
    retry: "重试",
    enable: "开启",
    enableLabel: "开启两步验证",
    disableButton: "关闭",
    disableLabel: "关闭两步验证",
    regenerateButton: "重新生成恢复码",
    cancel: "取消",
    next: "下一步",
    copyFailed: "复制失败，请手动选中后复制",
    identity: {
      emailLabel: "邮箱验证码",
      emailHint: "验证码会发到登录邮箱 {{email}}",
      emailSent: "验证码已发到 {{email}}，15 分钟内有效",
      passwordLabel: "当前密码",
      methodLoading: "正在确认用哪种方式验证身份…",
      methodFailed: "没读到验证身份的方式：{{reason}}",
      retry: "重试",
    },
    setup: {
      title: "开启两步验证",
      identityHint: "先验证一下是你本人",
      scanHint: "用验证器应用扫码，再输入它显示的 6 位动态码",
      codesTitle: "保存恢复码",
      codesHint: "两步验证已开启，最后一步：存好恢复码",
      expired:
        "这次设置已经失效（超时了，或者在网页上重新开始了设置），请重新验证身份后再扫码。",
      qrLabel: "两步验证的二维码，用验证器应用扫描",
      qrFailed: "二维码显示不出来，请用密钥手动添加",
      scanTip:
        "在验证器应用（如 Google Authenticator、Microsoft Authenticator）里添加账户，扫描这个二维码。",
      manualTitle: "扫不了码？手动添加：",
      account: "账户",
      key: "密钥",
      type: "类型",
      typeValue: "基于时间",
      copySecret: "复制密钥",
      secretCopied:
        "密钥已复制，请马上粘贴保存（尽量不进剪贴板历史，60 秒后清除）",
      secretCopiedFallback:
        "已通过普通剪贴板复制密钥（当前环境不支持受保护剪贴板，不会自动清除，且可能进入剪贴板历史；粘贴后请手动清空）",
      codeLabel: "验证器上的 6 位动态码",
      countdown: "还剩 {{time}}",
      submit: "开启",
    },
    codes: {
      warning:
        "验证器丢了或换了手机时，可以用恢复码登录，每个只能用一次。关掉这个窗口后就再也看不到了，建议现在保存为 TXT（支持受保护剪贴板的系统会在 60 秒后自动清除，不支持时会提示手动清理）。",
      listLabel: "恢复码",
      copyAll: "复制全部",
      copied: "已复制，请马上粘贴保存（尽量不进剪贴板历史，60 秒后清除）",
      copiedFallback:
        "已通过普通剪贴板复制恢复码（当前环境不支持受保护剪贴板，不会自动清除，且可能进入剪贴板历史；粘贴保存后请手动清空）",
      saveTxt: "保存为 TXT",
      saved: "已保存到 {{path}}",
      saveFailed: "没保存成功，请换个位置再试，或点「复制全部」",
      confirm: "我已经把恢复码存好了",
      done: "完成",
      empty:
        "这次没有拿到恢复码。请点「完成」，再用「重新生成恢复码」生成一组。",
      fileHeader: "LuchiKey 两步验证恢复码（每个只能用一次）",
      fileAccount: "账户：{{email}}",
      fileDate: "生成时间：{{date}}",
    },
    disable: {
      title: "关闭两步验证",
      hint: "验证身份后关闭",
      warning:
        "关闭后，登录只要密码，不再要验证器上的动态码，账号没那么安全了。",
      noCode: "关闭只需要验证身份（邮箱验证码或当前密码），不用输入动态码。",
      confirm: "确认关闭",
      done: "两步验证已关闭",
    },
    regenerate: {
      title: "重新生成恢复码",
      hint: "验证身份后生成 {{n}} 个新的恢复码",
      warning:
        "生成后，所有旧的恢复码马上作废，包括还没用过的。新的恢复码只显示这一次。",
      confirm: "生成新的恢复码",
      codesTitle: "新的恢复码",
      codesHint: "旧的恢复码已经全部作废，新的只显示这一次",
    },
    login: {
      useRecovery: "用恢复码",
      useTotp: "用动态码",
      recoveryHint: "验证器不在手边时，可以用恢复码登录 {{email}}",
      recoveryLabel: "恢复码",
      recoveryFieldHint: "开启两步验证时保存的恢复码，每个只能用一次",
      recoveryPlaceholder: "XXXX-XXXX",
      recoveryInvalid: "恢复码不对，或者已经用过了",
    },
  },
};

const zhTW: Messages = {
  twoFactor: {
    title: "兩步驟驗證",
    statusOn: "已開啟",
    statusOff: "未開啟",
    enabledOn: "{{date}} 開啟",
    codesLeft: "剩餘 {{n}} 個復原碼",
    codesNone: "沒有可用的復原碼了，建議重新產生",
    hintOff: "開啟後，登入時除了密碼，還要輸入驗證器應用程式上的 6 位數動態碼",
    featureOff: "網站沒有開放兩步驟驗證",
    featurePaused: "網站暫時關閉了兩步驟驗證，現在登入不用輸入動態碼",
    staysSignedIn:
      "開啟或關閉兩步驟驗證都不會讓本應用程式登出，下次登入時才依新的設定。",
    loading: "正在讀取兩步驟驗證的狀態…",
    loadFailed: "沒讀到兩步驟驗證的狀態：{{reason}}",
    retry: "重試",
    enable: "開啟",
    enableLabel: "開啟兩步驟驗證",
    disableButton: "關閉",
    disableLabel: "關閉兩步驟驗證",
    regenerateButton: "重新產生復原碼",
    cancel: "取消",
    next: "下一步",
    copyFailed: "複製失敗，請手動選取後複製",
    identity: {
      emailLabel: "信箱驗證碼",
      emailHint: "驗證碼會寄到登入信箱 {{email}}",
      emailSent: "驗證碼已寄到 {{email}}，15 分鐘內有效",
      passwordLabel: "目前的密碼",
      methodLoading: "正在確認用哪種方式驗證身分…",
      methodFailed: "沒讀到驗證身分的方式：{{reason}}",
      retry: "重試",
    },
    setup: {
      title: "開啟兩步驟驗證",
      identityHint: "先確認一下是你本人",
      scanHint: "用驗證器應用程式掃描 QR 碼，再輸入它顯示的 6 位數動態碼",
      codesTitle: "儲存復原碼",
      codesHint: "兩步驟驗證已開啟，最後一步：存好復原碼",
      expired:
        "這次設定已經失效（逾時了，或在網頁上重新開始了設定），請重新驗證身分後再掃描。",
      qrLabel: "兩步驟驗證的 QR 碼，用驗證器應用程式掃描",
      qrFailed: "QR 碼顯示不出來，請用金鑰手動新增",
      scanTip:
        "在驗證器應用程式（如 Google Authenticator、Microsoft Authenticator）裡新增帳號，掃描這個 QR 碼。",
      manualTitle: "無法掃描？手動新增：",
      account: "帳號",
      key: "金鑰",
      type: "類型",
      typeValue: "以時間為準",
      copySecret: "複製金鑰",
      secretCopied:
        "金鑰已複製，請馬上貼上儲存（盡量不進剪貼簿歷史，60 秒後清除）",
      secretCopiedFallback:
        "已透過一般剪貼簿複製金鑰（目前環境不支援受保護剪貼簿，不會自動清除，且可能進入剪貼簿歷史；貼上後請手動清空）",
      codeLabel: "驗證器上的 6 位數動態碼",
      countdown: "還剩 {{time}}",
      submit: "開啟",
    },
    codes: {
      warning:
        "驗證器遺失或換了手機時，可以用復原碼登入，每個只能用一次。關掉這個視窗後就再也看不到了，建議現在儲存為 TXT（支援受保護剪貼簿的系統會在 60 秒後自動清除，不支援時會提示手動清理）。",
      listLabel: "復原碼",
      copyAll: "全部複製",
      copied: "已複製，請馬上貼上儲存（盡量不進剪貼簿歷史，60 秒後清除）",
      copiedFallback:
        "已透過一般剪貼簿複製復原碼（目前環境不支援受保護剪貼簿，不會自動清除，且可能進入剪貼簿歷史；貼上儲存後請手動清空）",
      saveTxt: "儲存為 TXT",
      saved: "已儲存到 {{path}}",
      saveFailed: "沒有儲存成功，請換個位置再試，或按「全部複製」",
      confirm: "我已經把復原碼存好了",
      done: "完成",
      empty:
        "這次沒有拿到復原碼。請按「完成」，再用「重新產生復原碼」產生一組。",
      fileHeader: "LuchiKey 兩步驟驗證復原碼（每個只能用一次）",
      fileAccount: "帳號：{{email}}",
      fileDate: "產生時間：{{date}}",
    },
    disable: {
      title: "關閉兩步驟驗證",
      hint: "驗證身分後關閉",
      warning:
        "關閉後，登入只要密碼，不再需要驗證器上的動態碼，帳號會比較不安全。",
      noCode: "關閉只需要驗證身分（信箱驗證碼或目前的密碼），不用輸入動態碼。",
      confirm: "確認關閉",
      done: "兩步驟驗證已關閉",
    },
    regenerate: {
      title: "重新產生復原碼",
      hint: "驗證身分後產生 {{n}} 個新的復原碼",
      warning:
        "產生後，所有舊的復原碼立刻失效，包括還沒用過的。新的復原碼只顯示這一次。",
      confirm: "產生新的復原碼",
      codesTitle: "新的復原碼",
      codesHint: "舊的復原碼已經全部失效，新的只顯示這一次",
    },
    login: {
      useRecovery: "用復原碼",
      useTotp: "用動態碼",
      recoveryHint: "驗證器不在手邊時，可以用復原碼登入 {{email}}",
      recoveryLabel: "復原碼",
      recoveryFieldHint: "開啟兩步驟驗證時儲存的復原碼，每個只能用一次",
      recoveryPlaceholder: "XXXX-XXXX",
      recoveryInvalid: "復原碼不對，或已經用過了",
    },
  },
};

const en: Messages = {
  twoFactor: {
    title: "Two-step verification",
    statusOn: "On",
    statusOff: "Off",
    enabledOn: "Turned on {{date}}",
    codesLeft: "Recovery codes left: {{n}}",
    codesNone: "No recovery codes left. Generate new ones",
    hintOff:
      "When on, sign-in also asks for the 6-digit code from your authenticator app",
    featureOff: "This site does not offer two-step verification",
    featurePaused:
      "The site has paused two-step verification, so sign-in does not ask for a code right now",
    staysSignedIn:
      "Turning two-step verification on or off does not sign this app out. The change applies the next time you sign in.",
    loading: "Loading two-step verification…",
    loadFailed: "Could not load two-step verification: {{reason}}",
    retry: "Retry",
    enable: "Turn on",
    enableLabel: "Turn on two-step verification",
    disableButton: "Turn off",
    disableLabel: "Turn off two-step verification",
    regenerateButton: "New recovery codes",
    cancel: "Cancel",
    next: "Next",
    copyFailed: "Could not copy. Select the text and copy it by hand",
    identity: {
      emailLabel: "Email code",
      emailHint: "The code goes to your sign-in email {{email}}",
      emailSent: "Code sent to {{email}}. It works for 15 minutes",
      passwordLabel: "Current password",
      methodLoading: "Checking how to verify it's you…",
      methodFailed: "Could not check how to verify it's you: {{reason}}",
      retry: "Retry",
    },
    setup: {
      title: "Turn on two-step verification",
      identityHint: "First, confirm it's you",
      scanHint:
        "Scan the QR code with an authenticator app, then enter the 6-digit code it shows",
      codesTitle: "Save your recovery codes",
      codesHint:
        "Two-step verification is on. One last step: save your recovery codes",
      expired:
        "This setup is no longer valid (it timed out, or setup was started again on the website). Verify it's you again, then scan the new code.",
      qrLabel:
        "Two-step verification QR code to scan with an authenticator app",
      qrFailed: "The QR code could not be shown. Add the key by hand instead",
      scanTip:
        "In an authenticator app (such as Google Authenticator or Microsoft Authenticator), add an account and scan this QR code.",
      manualTitle: "Can't scan? Add it by hand:",
      account: "Account",
      key: "Key",
      type: "Type",
      typeValue: "Time-based",
      copySecret: "Copy key",
      secretCopied:
        "Key copied. Paste and save it now (kept out of clipboard history where supported, cleared after 60 s)",
      secretCopiedFallback:
        "Key copied via the standard clipboard (protected clipboard is unavailable here; it will not auto-clear and may enter clipboard history—clear it manually after pasting)",
      codeLabel: "6-digit code from your authenticator",
      countdown: "{{time}} left",
      submit: "Turn on",
    },
    codes: {
      warning:
        "If you lose your authenticator or change phones, you can sign in with a recovery code. Each code works once. You can't see them again after closing this window, so save them as TXT now (where protected clipboard is supported, copied codes auto-clear after 60 s; otherwise clear them manually).",
      listLabel: "Recovery codes",
      copyAll: "Copy all",
      copied:
        "Copied. Paste and save them now (kept out of clipboard history where supported, cleared after 60 s)",
      copiedFallback:
        "Copied via the standard clipboard (protected clipboard is unavailable here; it will not auto-clear and may enter clipboard history—clear it manually after saving)",
      saveTxt: "Save as TXT",
      saved: "Saved to {{path}}",
      saveFailed:
        "Could not save the file. Try another location, or use “Copy all”",
      confirm: "I have saved my recovery codes",
      done: "Done",
      empty:
        "No recovery codes came back this time. Click Done, then use New recovery codes to get a set.",
      fileHeader:
        "LuchiKey two-step verification recovery codes (each works once)",
      fileAccount: "Account: {{email}}",
      fileDate: "Generated: {{date}}",
    },
    disable: {
      title: "Turn off two-step verification",
      hint: "Verify it's you to turn it off",
      warning:
        "After you turn it off, sign-in only needs your password, not a code from your authenticator, so your account is less safe.",
      noCode:
        "Turning it off only needs you to verify it's you (email code or current password), not an authenticator code.",
      confirm: "Turn off",
      done: "Two-step verification is off",
    },
    regenerate: {
      title: "New recovery codes",
      hint: "Verify it's you to get {{n}} new recovery codes",
      warning:
        "All your old recovery codes stop working right away, including unused ones. The new codes are shown only once.",
      confirm: "Get new codes",
      codesTitle: "Your new recovery codes",
      codesHint:
        "Your old recovery codes no longer work. The new ones are shown only once",
    },
    login: {
      useRecovery: "Use a recovery code",
      useTotp: "Use an authenticator code",
      recoveryHint:
        "Don't have your authenticator? Sign in to {{email}} with a recovery code",
      recoveryLabel: "Recovery code",
      recoveryFieldHint:
        "One of the recovery codes you saved when you turned on two-step verification. Each works once",
      recoveryPlaceholder: "XXXX-XXXX",
      recoveryInvalid: "The recovery code is wrong or was already used",
    },
  },
};

export const TWO_FACTOR_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
