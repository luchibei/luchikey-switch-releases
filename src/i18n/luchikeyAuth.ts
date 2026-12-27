/**
 * LuchiKey 客户端（第 4 批）：注册、找回密码、重设密码、登录页说明的文案，并进 `luchikey.*`。
 * 三种语言的键和占位符必须一致（`tests/i18n/brand.test.ts` 检查）。数字一律用 `{{n}}`：
 * 用 `{{count}}` 时 i18next 会去找复数形式的键。
 *
 * 用词跟网页控制台一致：「邀请码」是站点发的注册凭证（`invitation_code`），朋友给的叫
 * 「推荐人的邀请码」（`aff_code`，网页的邀请返利页也叫它「我的邀请码」）。
 */

type Messages = { [key: string]: string | Messages };

const zh: Messages = {
  auth: {
    registerTitle: "注册账号",
    registerSubtitle: "用邮箱注册 LuchiKey 账号，注册后直接登录",
    forgotTitle: "找回密码",
    forgotSubtitle: "我们会把重设密码的链接发到你的邮箱",
    resetTitle: "重设密码",
    resetSubtitle: "粘贴邮件里的链接，设一个新密码",
    backToLogin: "返回登录",
    registerClosed: "暂不开放注册",
    forgotNudgeClosed:
      "密码多次输错会被暂时锁定。站点没开放找回密码，请联系客服。",
    emailRequired: "请输入邮箱",
    emailInvalid: "邮箱格式不对，请检查一下",
    passwordHint: "至少 6 个字符",
    passwordTooLong: "密码太长了：最多 72 个字节（一个汉字算 3 个字节）",
    passwordBytesOver:
      "已超出上限（{{bytes}}/{{max}} 字节；中文占 3 字节、表情占 4 字节）",
    passwordBytesNear:
      "剩余 {{remaining}} 字节可用（{{bytes}}/{{max}} UTF-8 字节；中文占 3 字节、表情占 4 字节）",
    confirmRequired: "请再输入一次密码",
    passwordMismatch: "两次输入的密码不一致",
    checkFailed: "暂时没检查成，提交时站点会再核对",
    listSeparator: "、",
    notice: {
      passwordChanged: "密码已修改，请用新密码重新登录",
      emailBound: "已绑定登录邮箱 {{email}}，请用它和刚设的密码登录",
      emailChanged: "登录邮箱已换成 {{email}}，请重新登录",
      signedOutEverywhere:
        "已退出这台电脑；其他设备的登录到期后不能再续期，请重新登录",
      passwordReset: "密码已重设，请用新密码登录",
      dismiss: "关闭提示",
    },
    register: {
      confirmPassword: "确认密码",
      confirmPlaceholder: "再输入一次密码",
      emailCode: "邮箱验证码",
      codePlaceholder: "6 位数字",
      codeSent: "验证码已发到 {{email}}，15 分钟内有效",
      codeRequired: "请输入邮件里的 6 位验证码",
      emailExists: "这个邮箱已经注册过了，直接登录就行；忘了密码可以找回",
      allowedSuffixes: "只能用这些邮箱注册：{{suffixes}}",
      suffixMore: "{{list}} 等，另外还有 {{n}} 种",
      suffixNotAllowed: "这个邮箱不能注册，请换成：{{suffixes}}",
      invitationCode: "邀请码",
      invitationPlaceholder: "请输入邀请码",
      invitationRequired: "请输入邀请码",
      invitationChecking: "正在检查邀请码…",
      invitationValid: "邀请码有效",
      invitationInvalid: "邀请码无效或已被使用",
      promoCode: "优惠码（可选）",
      promoPlaceholder: "有优惠码就填上",
      promoChecking: "正在检查优惠码…",
      promoValid: "优惠码有效",
      promoBonus: "注册后送 {{amount}}",
      promoNotFound: "优惠码不存在",
      promoExpired: "这个优惠码已过期",
      promoDisabled: "这个优惠码已停用",
      promoMaxUsed: "这个优惠码已经被领完了",
      promoAlreadyUsed: "你已经用过这个优惠码",
      promoInvalid: "优惠码无效",
      promoBlocking: "优惠码无效：请改一下，或者清空后再注册",
      affCompatHint: "站点开了「同时享受」：邀请码和推荐人的邀请码可以一起填",
      affCode: "推荐人的邀请码（可选）",
      affPlaceholder: "朋友发给你的码，或者整条邀请链接",
      affInvalid: "这不像推荐人的邀请码，请填朋友发给你的码或整条邀请链接",
      affFromLink: "已从邀请链接里取出推荐人的邀请码 {{code}}",
      affLinkNoCode: "这条链接里没有推荐人的邀请码，请向朋友要邀请链接或邀请码",
      affForeignLink: "这不是 LuchiKey 的邀请链接",
      promoFromLink: "链接里还带了优惠码 {{code}}，已填到「优惠码」里",
      lotteryInvite:
        "这是抽奖邀请链接：在应用里注册也能绑定推荐人，但抽奖邀请要在控制台窗口里注册才能领。",
      lotteryInviteOpen: "在控制台窗口注册",
      oauthWeb:
        "想用 {{providers}} 注册？可以在控制台窗口里注册（网页会让你设一个密码），注册后回到这里用那个邮箱和密码登录。",
      oauthWebOpen: "在控制台窗口注册",
      submit: "注册并登录",
      submitting: "正在注册…",
      signIn: "去登录",
      signedIn: "注册成功，已登录 {{email}}",
    },
    forgot: {
      send: "发送重设邮件",
      sending: "正在发送…",
      sent: "如果 {{email}} 注册过账号，重设密码的邮件已经发出。邮件里的链接 30 分钟内有效，只有最新的一封能用；没看到请翻翻垃圾邮件。",
      sentNext:
        "直接点邮件里的链接，在打开的网页上设好新密码，再回到这里用新密码登录。",
      backToSignIn: "改好了，去登录",
      pasteInstead: "链接点不开？把它粘贴到应用里重设",
      haveEmail: "已经收到重设邮件了？",
      openWeb: "在网页控制台里找回密码",
    },
    oauth: {
      fallback:
        "用 GitHub、Google 等第三方账号注册的，在应用里也是用邮箱和密码登录；忘了密码可以点「忘记密码」。",
      summary: "用 {{providers}} 注册的账号，在应用里也是用邮箱和密码登录。",
      howToSignIn: "怎么登录？",
      collapse: "收起",
      stepEmail: "邮箱：你 {{providers}} 账号的邮箱。",
      stepPassword:
        "密码：在网页上用 {{providers}} 注册时设的那个（网页注册时必须设密码）。",
      resetPassword: "忘了密码，重设一下",
      forgotClosed:
        "站点没开放找回密码：可以在控制台窗口里登录后，到「个人设置」改密码。",
      consoleSignIn: "在控制台窗口里用 {{providers}} 登录",
      consoleNote:
        "控制台窗口里登录不会让应用也登录：登录后可以在「个人设置」里改密码，再回到这里用邮箱和新密码登录。",
      others:
        "用 {{providers}} 注册的：先在控制台窗口的「个人设置」里绑定登录邮箱并设好密码，再回来登录。",
      openProfile: "打开个人设置",
      wechat: "微信",
      dingtalk: "钉钉",
    },
    browserAuth: {
      divider: "或使用以下方式",
      continueWith: "使用 {{provider}} 登录",
      passkey: "使用通行密钥登录",
      captchaLogin: "在浏览器中完成安全验证并登录",
      captchaRegister: "在浏览器中完成安全验证并注册",
      captchaForgot: "在浏览器中完成安全验证",
      waitingTitle: "正在浏览器中完成验证…",
      waitingHint:
        "请在已打开的系统浏览器中完成「{{method}}」验证，完成后将自动回到应用。",
      reopen: "重新打开",
      cancel: "取消",
      timeout: "浏览器验证已超时，请重试。",
      externalCaptchaNotice:
        "站点已开启安全人机验证，无法在应用内直接提交密码，请点击下方按钮在浏览器中完成验证并登录。",
      switchAccountHint:
        "若系统浏览器已登录其他账号，请先在网页右上角退出登录，再授权目标账号。",
      switchAccountPreHint:
        "切换账号提示：若系统浏览器仍登录着旧账号，请先在网页退出后再使用浏览器登录。",
    },
    emailCode: {
      invalidCode: "请输入 6 位数字验证码",
      createdSignedIn:
        "已为你创建新账号 {{email}} 并登录，可稍后在「账号与安全」设置登录密码",
      typoSuggestion: "邮箱域名可能拼写有误，你是不是想输入",
    },
    legal: {
      entry: "用户协议与隐私",
      title: "用户协议与隐私",
      subtitle: "注册、登录时同意的协议全文",
      empty: "站点目前没有要求同意的协议。",
      back: "返回协议列表",
    },
    explore: {
      title: "先了解一下",
      prices: "看看模型和价格",
      tutorial: "使用教程",
    },
    reset: {
      link: "粘贴邮件里的重设链接",
      linkPlaceholder: "https://…/reset-password?…",
      paste: "粘贴",
      pasteFailed: "没读到剪贴板，请直接在输入框里粘贴",
      linkInvalid:
        "这不是本站的重设链接。请从最新那封邮件里，把链接整个复制过来",
      email: "账号邮箱",
      newPassword: "新密码",
      confirmPassword: "确认新密码",
      confirmPlaceholder: "再输入一次新密码",
      signOutHint: "重设后，所有设备上的登录都会退出，要用新密码重新登录",
      submit: "重设密码",
      submitting: "正在重设…",
      resend: "重新发送",
    },
  },
};

const zhTW: Messages = {
  auth: {
    registerTitle: "註冊帳號",
    registerSubtitle: "用信箱註冊 LuchiKey 帳號，註冊後直接登入",
    forgotTitle: "找回密碼",
    forgotSubtitle: "我們會把重設密碼的連結寄到你的信箱",
    resetTitle: "重設密碼",
    resetSubtitle: "貼上郵件裡的連結，設定新密碼",
    backToLogin: "返回登入",
    registerClosed: "暫不開放註冊",
    forgotNudgeClosed:
      "密碼多次輸錯會被暫時鎖定。網站沒開放找回密碼，請聯絡客服。",
    emailRequired: "請輸入信箱",
    emailInvalid: "信箱格式不對，請檢查一下",
    passwordHint: "至少 6 個字元",
    passwordTooLong: "密碼太長了：最多 72 個位元組（一個中文字算 3 個位元組）",
    passwordBytesOver:
      "已超出上限（{{bytes}}/{{max}} 位元組；中文占 3 位元組、表情占 4 位元組）",
    passwordBytesNear:
      "剩餘 {{remaining}} 位元組可用（{{bytes}}/{{max}} UTF-8 位元組；中文占 3 位元組、表情占 4 位元組）",
    confirmRequired: "請再輸入一次密碼",
    passwordMismatch: "兩次輸入的密碼不一致",
    checkFailed: "暫時沒檢查成，送出時網站會再核對",
    listSeparator: "、",
    notice: {
      passwordChanged: "密碼已修改，請用新密碼重新登入",
      emailBound: "已綁定登入信箱 {{email}}，請用它和剛設的密碼登入",
      emailChanged: "登入信箱已換成 {{email}}，請重新登入",
      signedOutEverywhere:
        "已登出這台電腦；其他裝置的登入到期後無法再續期，請重新登入",
      passwordReset: "密碼已重設，請用新密碼登入",
      dismiss: "關閉提示",
    },
    register: {
      confirmPassword: "確認密碼",
      confirmPlaceholder: "再輸入一次密碼",
      emailCode: "信箱驗證碼",
      codePlaceholder: "6 位數字",
      codeSent: "驗證碼已寄到 {{email}}，15 分鐘內有效",
      codeRequired: "請輸入郵件裡的 6 位數驗證碼",
      emailExists: "這個信箱已經註冊過了，直接登入就行；忘了密碼可以找回",
      allowedSuffixes: "只能用這些信箱註冊：{{suffixes}}",
      suffixMore: "{{list}} 等，另外還有 {{n}} 種",
      suffixNotAllowed: "這個信箱不能註冊，請換成：{{suffixes}}",
      invitationCode: "邀請碼",
      invitationPlaceholder: "請輸入邀請碼",
      invitationRequired: "請輸入邀請碼",
      invitationChecking: "正在檢查邀請碼…",
      invitationValid: "邀請碼有效",
      invitationInvalid: "邀請碼無效或已被使用",
      promoCode: "優惠碼（選填）",
      promoPlaceholder: "有優惠碼就填上",
      promoChecking: "正在檢查優惠碼…",
      promoValid: "優惠碼有效",
      promoBonus: "註冊後送 {{amount}}",
      promoNotFound: "優惠碼不存在",
      promoExpired: "這個優惠碼已過期",
      promoDisabled: "這個優惠碼已停用",
      promoMaxUsed: "這個優惠碼已經被領完了",
      promoAlreadyUsed: "你已經用過這個優惠碼",
      promoInvalid: "優惠碼無效",
      promoBlocking: "優惠碼無效：請改一下，或者清空後再註冊",
      affCompatHint: "網站開了「同時享受」：邀請碼和推薦人的邀請碼可以一起填",
      affCode: "推薦人的邀請碼（選填）",
      affPlaceholder: "朋友傳給你的碼，或者整條邀請連結",
      affInvalid: "這不像推薦人的邀請碼，請填朋友傳給你的碼或整條邀請連結",
      affFromLink: "已從邀請連結裡取出推薦人的邀請碼 {{code}}",
      affLinkNoCode: "這條連結裡沒有推薦人的邀請碼，請向朋友要邀請連結或邀請碼",
      affForeignLink: "這不是 LuchiKey 的邀請連結",
      promoFromLink: "連結裡還帶了優惠碼 {{code}}，已填到「優惠碼」裡",
      lotteryInvite:
        "這是抽獎邀請連結：在應用程式裡註冊也能綁定推薦人，但抽獎邀請要在控制台視窗裡註冊才能領。",
      lotteryInviteOpen: "在控制台視窗註冊",
      oauthWeb:
        "想用 {{providers}} 註冊？可以在控制台視窗裡註冊（網頁會讓你設一個密碼），註冊後回到這裡用那個信箱和密碼登入。",
      oauthWebOpen: "在控制台視窗註冊",
      submit: "註冊並登入",
      submitting: "正在註冊…",
      signIn: "去登入",
      signedIn: "註冊成功，已登入 {{email}}",
    },
    forgot: {
      send: "寄送重設郵件",
      sending: "正在寄送…",
      sent: "如果 {{email}} 註冊過帳號，重設密碼的郵件已經寄出。郵件裡的連結 30 分鐘內有效，只有最新的一封能用；沒看到請翻翻垃圾郵件。",
      sentNext:
        "直接點郵件裡的連結，在開啟的網頁上設好新密碼，再回到這裡用新密碼登入。",
      backToSignIn: "改好了，去登入",
      pasteInstead: "連結點不開？把它貼到應用程式裡重設",
      haveEmail: "已經收到重設郵件了？",
      openWeb: "在網頁控制台裡找回密碼",
    },
    oauth: {
      fallback:
        "用 GitHub、Google 等第三方帳號註冊的，在應用程式裡也是用信箱和密碼登入；忘了密碼可以點「忘記密碼」。",
      summary:
        "用 {{providers}} 註冊的帳號，在應用程式裡也是用信箱和密碼登入。",
      howToSignIn: "怎麼登入？",
      collapse: "收合",
      stepEmail: "信箱：你 {{providers}} 帳號的信箱。",
      stepPassword:
        "密碼：在網頁上用 {{providers}} 註冊時設的那個（網頁註冊時必須設密碼）。",
      resetPassword: "忘了密碼，重設一下",
      forgotClosed:
        "網站沒開放找回密碼：可以在控制台視窗裡登入後，到「個人設定」改密碼。",
      consoleSignIn: "在控制台視窗裡用 {{providers}} 登入",
      consoleNote:
        "控制台視窗裡登入不會讓應用程式也登入：登入後可以在「個人設定」裡改密碼，再回到這裡用信箱和新密碼登入。",
      others:
        "用 {{providers}} 註冊的：先在控制台視窗的「個人設定」裡綁定登入信箱並設好密碼，再回來登入。",
      openProfile: "開啟個人設定",
      wechat: "微信",
      dingtalk: "釘釘",
    },
    browserAuth: {
      divider: "或使用以下方式",
      continueWith: "使用 {{provider}} 登入",
      passkey: "使用通行金鑰登入",
      captchaLogin: "在瀏覽器中完成安全驗證並登入",
      captchaRegister: "在瀏覽器中完成安全驗證並註冊",
      captchaForgot: "在瀏覽器中完成安全驗證",
      waitingTitle: "正在瀏覽器中完成驗證…",
      waitingHint:
        "請在已開啟的系統瀏覽器中完成「{{method}}」驗證，完成後將自動回到應用程式。",
      reopen: "重新開啟",
      cancel: "取消",
      timeout: "瀏覽器驗證已逾時，請重試。",
      externalCaptchaNotice:
        "網站已啟用安全人機驗證，無法在應用程式內直接送出密碼，請點選下方按鈕在瀏覽器中完成驗證並登入。",
      switchAccountHint:
        "若系統瀏覽器已登入其他帳號，請先在網頁右上角登出，再授權目標帳號。",
      switchAccountPreHint:
        "切換帳號提示：若系統瀏覽器仍登入舊帳號，請先在網頁登出後再使用瀏覽器登入。",
    },
    emailCode: {
      invalidCode: "請輸入 6 位數字驗證碼",
      createdSignedIn:
        "已為你建立新帳號 {{email}} 並登入，可稍後在「帳號與安全」設定登入密碼",
      typoSuggestion: "信箱網域可能拼寫有誤，你是不是想輸入",
    },
    legal: {
      entry: "使用者協議與隱私",
      title: "使用者協議與隱私",
      subtitle: "註冊、登入時同意的協議全文",
      empty: "網站目前沒有要求同意的協議。",
      back: "返回協議清單",
    },
    explore: {
      title: "先了解一下",
      prices: "看看模型和價格",
      tutorial: "使用教學",
    },
    reset: {
      link: "貼上郵件裡的重設連結",
      linkPlaceholder: "https://…/reset-password?…",
      paste: "貼上",
      pasteFailed: "沒讀到剪貼簿，請直接在輸入框裡貼上",
      linkInvalid:
        "這不是本站的重設連結。請從最新那封郵件裡，把連結整個複製過來",
      email: "帳號信箱",
      newPassword: "新密碼",
      confirmPassword: "確認新密碼",
      confirmPlaceholder: "再輸入一次新密碼",
      signOutHint: "重設後，所有裝置上的登入都會登出，要用新密碼重新登入",
      submit: "重設密碼",
      submitting: "正在重設…",
      resend: "重新寄送",
    },
  },
};

const en: Messages = {
  auth: {
    registerTitle: "Create account",
    registerSubtitle:
      "Sign up for LuchiKey with your email; you are signed in right away",
    forgotTitle: "Forgot password",
    forgotSubtitle: "We will email you a link to reset your password",
    resetTitle: "Reset password",
    resetSubtitle: "Paste the link from the email and set a new password",
    backToLogin: "Back to sign-in",
    registerClosed: "Sign-up is closed for now",
    forgotNudgeClosed:
      "Too many wrong passwords lock sign-in for a while. This site does not offer password reset; contact support.",
    emailRequired: "Enter your email",
    emailInvalid: "This email address does not look right",
    passwordHint: "At least 6 characters",
    passwordTooLong:
      "The password is too long: at most 72 bytes (a Chinese character counts as 3)",
    passwordBytesOver:
      "Limit exceeded ({{bytes}}/{{max}} bytes; CJK characters use 3 bytes, emoji 4)",
    passwordBytesNear:
      "{{remaining}} bytes remaining ({{bytes}}/{{max}} UTF-8 bytes; CJK characters use 3 bytes, emoji 4)",
    confirmRequired: "Enter the password again",
    passwordMismatch: "The passwords do not match",
    checkFailed:
      "Could not check it right now. The site checks it again when you submit",
    listSeparator: ", ",
    notice: {
      passwordChanged:
        "Your password was changed. Sign in again with the new password",
      emailBound:
        "Sign-in email {{email}} is bound. Sign in with it and the password you just set",
      emailChanged: "Your sign-in email is now {{email}}. Sign in again",
      signedOutEverywhere:
        "Signed out on this computer. Other devices cannot renew their sessions once they expire. Sign in again",
      passwordReset: "Your password was reset. Sign in with the new password",
      dismiss: "Dismiss",
    },
    register: {
      confirmPassword: "Confirm password",
      confirmPlaceholder: "Enter the password again",
      emailCode: "Email code",
      codePlaceholder: "6 digits",
      codeSent: "Code sent to {{email}}. It is valid for 15 minutes",
      codeRequired: "Enter the 6-digit code from the email",
      emailExists:
        "This email is already registered. Sign in instead, or reset the password if you forgot it",
      allowedSuffixes: "Only these emails can sign up: {{suffixes}}",
      suffixMore: "{{list}} and {{n}} more",
      suffixNotAllowed: "This email cannot sign up. Use one of: {{suffixes}}",
      invitationCode: "Invitation code",
      invitationPlaceholder: "Enter the invitation code",
      invitationRequired: "Enter the invitation code",
      invitationChecking: "Checking the invitation code…",
      invitationValid: "The invitation code is valid",
      invitationInvalid: "The invitation code is invalid or already used",
      promoCode: "Promo code (optional)",
      promoPlaceholder: "Enter it if you have one",
      promoChecking: "Checking the promo code…",
      promoValid: "The promo code is valid",
      promoBonus: "You get {{amount}} after signing up",
      promoNotFound: "This promo code does not exist",
      promoExpired: "This promo code has expired",
      promoDisabled: "This promo code is disabled",
      promoMaxUsed: "This promo code has been used up",
      promoAlreadyUsed: "You have already used this promo code",
      promoInvalid: "The promo code is invalid",
      promoBlocking:
        "The promo code is invalid. Change it or clear it before signing up",
      affCompatHint:
        "This site lets you use an invitation code and a referrer's invite code together",
      affCode: "Referrer's invite code (optional)",
      affPlaceholder: "The code a friend sent you, or the whole invite link",
      affInvalid:
        "This does not look like a referrer's invite code. Enter the code or invite link a friend sent you",
      affFromLink: "Picked up referrer code {{code}} from the invite link",
      affLinkNoCode:
        "No referrer code in that link. Ask your friend for the invite code or link",
      affForeignLink: "This is not a LuchiKey invite link",
      promoFromLink:
        "Found promo code {{code}} in the link and filled it into Promo code",
      lotteryInvite:
        "This is a lucky-draw invite link: signing up here binds the referrer, but claiming the draw invite requires signing up in the console window.",
      lotteryInviteOpen: "Sign up in console window",
      oauthWeb:
        "Want to sign up with {{providers}}? Sign up in the console window (the site asks you to set a password), then return here to sign in with that email and password.",
      oauthWebOpen: "Sign up in console window",
      submit: "Sign up and sign in",
      submitting: "Signing up…",
      signIn: "Sign in instead",
      signedIn: "Signed up and signed in as {{email}}",
    },
    forgot: {
      send: "Send reset email",
      sending: "Sending…",
      sent: "If {{email}} has an account, a reset email is on its way. The link is valid for 30 minutes and only the newest email works. Check your spam folder if you do not see it.",
      sentNext:
        "Click the link in the email to set a new password on the webpage, then come back here to sign in.",
      backToSignIn: "Done, sign in",
      pasteInstead: "Link won't open? Paste it here to reset",
      haveEmail: "Already have a reset email?",
      openWeb: "Reset it in the web console",
    },
    oauth: {
      fallback:
        "Signed up with GitHub, Google or another account? Sign in here with that email and password, or use Forgot password.",
      summary:
        "Accounts created with {{providers}} also sign in here with email and password.",
      howToSignIn: "How to sign in?",
      collapse: "Hide",
      stepEmail: "Email: the email address of your {{providers}} account.",
      stepPassword:
        "Password: the password you set when signing up with {{providers}} on the web.",
      resetPassword: "Forgot password, reset it",
      forgotClosed:
        "Password reset is closed on this site: sign in via the console window and change it under Profile.",
      consoleSignIn: "Sign in with {{providers}} in console window",
      consoleNote:
        "Signing in inside the console window does not sign in the app: set or change a password under Profile there, then sign in here.",
      others:
        "Signed up with {{providers}}? Bind a sign-in email and set a password under Profile in the console window first.",
      openProfile: "Open Profile",
      wechat: "WeChat",
      dingtalk: "DingTalk",
    },
    browserAuth: {
      divider: "Or continue with",
      continueWith: "Continue with {{provider}}",
      passkey: "Sign in with Passkey",
      captchaLogin: "Verify & sign in via browser",
      captchaRegister: "Verify & sign up via browser",
      captchaForgot: "Complete security check in browser",
      waitingTitle: "Waiting for browser verification…",
      waitingHint:
        "Finish {{method}} in your system browser to return to the app automatically.",
      reopen: "Reopen",
      cancel: "Cancel",
      timeout: "Browser verification timed out. Please try again.",
      externalCaptchaNotice:
        "This site requires an external security check. Complete sign-in in your browser using the button below.",
      switchAccountHint:
        "If your system browser is already signed into another account, sign out on the webpage first before authorizing.",
      switchAccountPreHint:
        "Switching accounts? If your system browser is still signed into a previous account, sign out on the webpage first.",
    },
    emailCode: {
      invalidCode: "Enter a 6-digit numeric verification code",
      createdSignedIn:
        "Created your new account {{email}} and signed in. You can set a sign-in password later under Account & security",
      typoSuggestion: "Check your email domain — did you mean",
    },
    legal: {
      entry: "Terms & Privacy",
      title: "Terms & Privacy",
      subtitle: "Full text of the agreements accepted at sign-up and sign-in",
      empty: "This site has no agreements required right now.",
      back: "Back to agreements",
    },
    explore: {
      title: "Take a look first",
      prices: "Models & prices",
      tutorial: "Tutorial",
    },
    reset: {
      link: "Paste the reset link from the email",
      linkPlaceholder: "https://…/reset-password?…",
      paste: "Paste",
      pasteFailed: "Could not read the clipboard. Paste into the box directly",
      linkInvalid:
        "This is not a reset link from this site. Copy the whole link from the newest email",
      email: "Account email",
      newPassword: "New password",
      confirmPassword: "Confirm new password",
      confirmPlaceholder: "Enter the new password again",
      signOutHint:
        "Resetting signs you out on every device; sign in again with the new password",
      submit: "Reset password",
      submitting: "Resetting…",
      resend: "Send a new link",
    },
  },
};

export const AUTH_MESSAGES = { zh, "zh-TW": zhTW, en } as const;
