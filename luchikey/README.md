# LuchiKey Switch

给 LuchiKey 中转站用户的桌面工具：在中转站和官方账号之间一键切换 Claude Code、Codex、Gemini CLI，切换前后本地会话照常可用。

基于开源项目 [CC Switch](https://github.com/farion1231/cc-switch)（MIT License，Copyright (c) 2025 Jason Young）v4.0.47。根目录的 `LICENSE` 必须保留。

这个目录放本版本自己的东西；上游的文件尽量少改，方便以后合并上游的新版本。

## 和上游的区别

| 方面 | 上游 CC Switch | LuchiKey Switch |
|---|---|---|
| 应用名、图标 | CC Switch | 界面上显示「LuchiKey」（见下面「名字」一节），图标是中转站的 logo |
| 数据目录 | `~/.cc-switch` | `~/.luchikey-switch`（两个应用可以装在同一台电脑上，互不影响） |
| 应用标识 | `com.ccswitch.desktop` | `com.luchikey.switch` |
| 深链接协议 | `ccswitch://` | `luchikey://`，参数格式完全相同；也能解析 `ccswitch://` 链接，但系统里只注册 `luchikey` |
| 添加供应商的预设 | 上百个第三方服务 | 只列官方登录和 LuchiKey；别家服务用「自定义配置」手动添加 |
| 主页面显示的工具 | 十几个 | 默认只显示 Claude Code、Codex、Gemini CLI，其余在「应用」页打开 |
| 一键配置 | 无 | 工具页面顶部的切换条：粘贴 API Key，自动识别能用于哪些工具，建好卡片并切过去 |
| 中转站账号 | 无 | 应用里原生登录，首页、API Key、钱包是原生页面（见下文「应用里的 LuchiKey 账号」）；充值、签到、订单等在应用自己的窗口里打开中转站控制台，控制台里点「导入到 CCS」直接导入本应用（见下文「应用里的中转站控制台」） |
| Codex 会话 | 「统一 Codex 会话历史」默认关 | 默认开，并迁入已有的官方会话；另外把中转站控制台写过的分组（`OpenAI`、`sub2api`、`luchikey`）并进来 |
| 自动更新 | 走上游 GitHub Releases 通道 | 走自有静态分发站（`https://static.luchikey.com/luchikey-switch/latest.json`）+ minisign Ed25519 验签（含版本防降级校验） |
| WebDAV / S3 同步的默认目录 | `cc-switch-sync` | `luchikey-switch-sync`（不和上游的同步数据混在一起；已经填过的不改） |
| 版本号 | 4.0.47 | 自己编号，从 1.0.0 起 |

### 为什么要迁移 Codex 会话

Codex 桌面版 26.1103（CLI 0.167）起，一个会话记着它创建时的 provider id，和当前配置里选中的不一致就只能看、不能继续，`codex resume` 也只列当前这组。

- 官方账号的会话记在内置的 `openai` 下。
- 本应用把所有第三方写成 `custom`。
- 中转站的老用户照控制台的说明手工配置，会话记在 `OpenAI`（一键配置脚本，注意大写）、`sub2api`（旧导入链接）或 `luchikey`（教程里的并存方案）下。

不处理的话，装上本应用切一次，原来的会话就全被锁住。所以：

1. 「统一 Codex 会话历史」默认开：官方卡也用 `custom` 这个 id 运行（认证仍走官方登录），官方会话迁进 `custom`。迁移前备份到 `~/.luchikey-switch/backups/codex-official-history-unify-v1/`，在设置里关掉开关时可以按备份还原。这是上游已有的功能，只是改了默认值。
2. 新增 `src-tauri/src/codex_history_migration/relay.rs`：把上面三个中转站旧 id 下的会话迁进 `custom`，备份在 `~/.luchikey-switch/backups/codex-relay-history-provider-migration-v1/`。大小写精确匹配，不会碰官方的 `openai`。
3. 两个迁移在启动时跑，也在每次切换 Codex 之后跑（主界面、托盘、导入时勾了「启用」的深链接），打开「统一会话历史」开关时也跑。上游只在启动和打开开关时跑。
4. **Codex 开着的时候不迁。** Codex 一直开着当前会话的文件往后追加，迁移要替换会话文件（写临时文件再改名），替换后它再写的内容就丢了。所以迁移在后台等所有 Codex 进程退出（每 10 秒看一次，最多等 12 小时，等不到就留到下次启动或切换；迁的时候又来了请求，迁完再按新配置跑一轮），再动文件（`codex_history_migration/running.rs` 查进程）。只认会写会话的程序：`codex`（命令行、桌面版和编辑器插件的 app-server）、npm 版带平台后缀的 `codex-x86_64-…` 这类，以及从源码装时单独出的 `codex-exec` 等几个。应用商店版 Codex 装的 `codex-windows-sandbox-service.exe` 是开机自启的服务，Codex 关了它也一直在跑；`codex-code-mode-host` 等辅助程序也不写会话。这些都不算，算进来的话迁移永远等不到 Codex 退出（11-25 修过一次）。看不出有没有在运行时照上游的做法直接迁。

迁完会弹提示，之后打开 Codex 就能继续旧会话。

「统一会话历史」开关关掉时可以按备份还原，这一步是上游的，不等 Codex 退出，还原前要先关掉 Codex。

Claude Code 和 Gemini CLI 的会话不按供应商分组，切换不影响。

### 跨中转站和官方续聊：Codex 的加密内容

分到同一组只解决了「能不能继续」。Codex 会把每一轮的推理过程（`encrypted_content`）和远程压缩的结果存进会话文件，续聊时原样发回后端，而这些密文只有签发它的那家后端解得开：

| 方向 | 推理密文 | 压缩结果 |
|---|---|---|
| 官方会话 → 中转站继续 | 网关遇到解不开的会自己去掉再重试（网关已有功能），没问题 | 官方默认用远程压缩，结果是密文，中转站解不开。本版本让官方镜像表写 `capabilities.remote_compaction = "unsupported"`（`live/project/codex.rs` 的 `direct_official_mirror_table`），官方也改用本地压缩（明文摘要），之后的会话就没问题了；改之前远程压缩过的会话仍然续不了 |
| 中转站会话 → 官方继续 | **官方会拒绝整个请求，Codex 自己不会去掉。这一类会话在官方续不了**，要在中转站继续，或在官方新开会话 | 中转站那张表不叫 "OpenAI"，Codex 对它本来就用本地压缩，没问题 |

「中转站会话 → 官方继续」没有在本地解决，原因：

- Codex 不会自动丢弃没有密文的推理条目，把密文清空的条目照样发出去，官方仍然拒绝。
- 删掉会话文件里的行也不行。新版 Codex 续聊、分叉出来的子会话按**字节偏移**引用父会话文件的前缀（`history_base.end_byte_offset`），state DB 的 `thread_turns` 也记着每一轮的字节位置；文件变短以后这些偏移全错，会话可能直接打不开。
- 真要解决只能让官方请求也经过本地代理、在被拒时去掉推理再重试（上游「路由」模式的 `opaque_state_rectifier`），代价是 Codex 离不开这个应用在后台运行。

应用里的提示：首次启动的说明里写了这个例外；第一次用切换条把 Codex 切到官方时再提示一次（只提示一次，记在浏览器存储 `luchikey:codexOfficialHintShown`）。

同样因为字节偏移，迁移会话分组时第一行改完必须和原来一样长：`openai`、`OpenAI` 和 `custom` 一样长；`sub2api`、`luchikey` 更长，改完用 JSON 允许的空格补齐（`relay.rs` 的 `pad_json_line`）。

### 应用里的中转站控制台

钱包栏的「充值」「每日签到」、钱包页的订单等入口和各处「控制台」「去控制台获取 Key」都在应用自己的窗口（标签 `luchikey-console`）里打开 `https://sub2api.luchikey.com`。用户在里面登录（密码 + 图形验证码 + 两步验证、GitHub、Google、注册、找回密码都是控制台自己的页面），用法和网页版完全一样，控制台更新了这里也立即是新的。

控制台窗口的登录和应用自己的登录（见下文「应用里的 LuchiKey 账号」）是两份，不共用会话。原因（控制台窗口先做、原生登录后做时查过网关源码）：

- 网关的刷新令牌每用一次就换新的，旧的立即作废。应用和控制台共用一个会话的话，谁先刷新另一个就掉线。网关后台还有「会话绑定 IP/UA」开关（默认关），开着时换了 User-Agent 整个会话都会被吊销。所以应用的原生登录有自己的会话和刷新令牌。
- GitHub / Google 登录靠 `/api/v1/auth/oauth` 下的 state cookie，只有在控制台页面里走才不容易坏，所以这两种登录、注册、找回密码仍在控制台窗口里做；应用的原生登录只做邮箱 + 密码 + 图形验证码（+ 两步验证）。
- 以后要做「控制台免登录」（P1）：网关已有「交接码」（`POST /api/v1/auth/studio-handoff` 生成，`/exchange` 换成一个**新的**会话，45 秒、只能用一次），可以给控制台窗口换一个独立的会话，不用改网关后端。

设计要点：

- **单独的 WebView 数据目录**（`<应用本地数据目录>/relay-console`，Windows 上是 `%LOCALAPPDATA%\com.luchikey.switch\relay-console`）：控制台的登录状态和主界面的本地存储分开，网页读不到主界面的数据；「退出控制台登录」只清这个目录（`clear_all_browsing_data`），不影响主界面。它也是单独的 WebView2 进程，关掉控制台窗口就释放。
- **应用命令只给应用自己的页面用**（`src-tauri/src/ipc_guard.rs`）：上游没有写应用命令的 ACL 清单，Tauri 只按 capability 检查插件命令，几百个应用命令对任何拿得到 IPC 的页面都开放；而 Tauri 会把 IPC 注入每个页面，远程网页也一样。所以 `lib.rs` 里 `generate_handler!` 外面包了一层 `ipc_guard::guard`：只放行 `Origin`（没有时看 webview 当前地址）是 `tauri://localhost`、`http(s)://tauri.localhost`（开发模式加 `devUrl`）的调用，控制台窗口一律拒绝。插件命令照旧由 capability 管，控制台窗口不在任何 capability 里。
- **窗口里只放控制台**（`src-tauri/src/relay_console/policy.rs`）：窗口没有地址栏和返回键，只留控制台本身和 GitHub、Google 登录要经过的页面；商店、图片站、支付页等别的网站交给系统浏览器；`luchikey://`、`ccswitch://`（控制台「导入到 CCS」生成的）不交给系统，直接进本应用的导入流程（主窗口弹确认框，和从浏览器点进来的链接一样）；`cherrystudio://` 交给系统；其余拦下。
- **新窗口（`target=_blank`、`window.open`、Ctrl / Shift / 中键点链接）不建第二个 WebView**（`policy.rs` 的 `classify_new_window`）：别的网站交给系统浏览器；控制台里只读、和登录无关、本来就是「另开一页对照着看」的页面（`READING_PAGES`：API 文档、服务条款和隐私政策）也交给系统浏览器——窗口没有返回键，原地打开的话用户回不到刚才那一页，登录页上点开服务条款登录表单就没了；控制台其余的页面（付款流程用 `window.open` 开的那一步、要登录才能看的页面）在控制台窗口里打开，因为系统浏览器里没有这个窗口的登录。教程、模型广场不登录也能看，但登录后内容不一样（分组价格、自己的 Key），所以留在窗口里。网关前端新增只读的文档类页面时，把路径加进 `READING_PAGES`。
- **窗口从不给页面一个新窗口对象**：`window.open` 在页面里拿到的是 `null`（11-23 在真机上测过，`about:blank` 也一样）。控制台前端对此都有退路：付款页退回 `location.href`，顶栏的生图 / 对话入口（先开 `about:blank` 再跳转）退回直接 `window.open(目标地址)`，最后都由上面的规则交给系统浏览器。
- **补上插件脚本在这个窗口里弄坏的东西**（`relay_console/page_fixes.js`，只注入控制台窗口）。Tauri 把每个插件的页面脚本注入应用的所有窗口，连页面里的子框架都有份（真机上测过：新建的 iframe、带 sandbox 的 iframe 里都已经被注入）；这些脚本把浏览器原有的行为换成调用插件命令，而控制台窗口没有任何 capability，命令一律被拒绝：
  - **opener 插件**拦下 `target=_blank` 的链接和 Ctrl / Shift + 点击，改成调用 `plugin:opener|open_url`：控制台里所有「在新窗口打开」的链接点了都没反应（顶栏的商店、文档，会员代充页的商店链接，登录页的服务条款，付款页的备用链接）。`page_fixes.js` 挂在 `document` 上（插件挂在 `window` 上，冒泡时先到 `document`），接手同样的点击，改成 `window.open`，于是请求走到上面的新窗口规则；它调用过 `preventDefault`，插件就不再处理。页面元素上自己处理过的点击（`@click.prevent`，如顶栏的生图、对话入口）它不碰。
  - **dialog 插件**把 `window.confirm` 换成一个 async 函数、把 `window.alert` 换成调用插件：`confirm()` 立刻返回一个 Promise（永远算「是」），页面里 `if (!confirm(...)) return` 这样的确认形同虚设——批量生图页的删除、付款页「实付金额和报价不一致」的确认、管理页的各种删除都被直接跳过，也不弹任何框；`alert()` 什么都不显示。原生的 `confirm` / `alert` 拿不回来（它们是 `window` 自己的属性，新建的 iframe 里同样被换过），插件没有动 `prompt`，所以 `page_fixes.js` 用原生的 `prompt` 顶上：对话框里多一个用不着的输入框，但「确定 / 取消」的含义、页面在用户回答之前停住这两点和原来一样。哪天插件不再动 `confirm` / `alert`，脚本自动让位给原生的。
  - 测试 `tests/lib/luchikey/consolePageFixes.test.ts` 把这个脚本文件和两个插件脚本的逻辑放在一起跑；真机上用 `smoke-console-links.mjs`、`smoke-console-dialogs.mjs` 验证。合并上游时如果 opener / dialog 插件升级，看一眼它们的 `guest-js/init.ts` 有没有改；新加的插件如果也注入页面脚本，同样要在这里兜住。彻底的办法见「还没做的」里的单独进程。
- **同一个地址两秒内只交给系统一次**（`relay_console/mod.rs` 的 `ExternalOpens`）：付款页先 `window.open(付款地址)`，窗口没开成（这里从不开新窗口）就退回 `location.href = 付款地址`，两次请求都会走到「交给系统浏览器」，不去重的话浏览器里会开出两个一样的付款页。
- **窗口大小跟着屏幕走**（11-24 在真机上验证过，单屏 2560×1600、200% 缩放：旧版本记下的过大窗口打开时收回工作区，看得见的下边缘正好落在任务栏上沿；贴在左边的窗口关掉再开，回到原处、一个像素不差；最大化的关掉再开仍是最大化；还原之后再开是普通窗口、在工作区以内。多块屏幕、125% / 150% 缩放、Windows 10 没有试过）：默认 1200×820，主屏幕放不下时先缩小（第一次打开、没有记下的大小时，窗口居中在主屏幕上，就是这个大小）。窗口先建好（不显示），按它实际所在的屏幕收回工作区（去掉任务栏之后的地方），然后才显示（`relay_console/mod.rs` 的 `fit_before_show`；Windows 和 macOS，Linux 见限制三）。用的是主窗口那一套 `window_fit`：读窗口、算修正、应用修正的步骤在 `fit_window` 里两边共用，`fit_to_work_area_with` 是给不在 `tauri.conf.json` 里的窗口用的入口；合并上游对 `fit_to_work_area` 的改动时要落到 `fit_window` 里。
  - 为什么必须在建好之后收：上游的 window-state 插件会在窗口建好之后把上次记下的大小和位置恢复回来，盖掉建窗口时给的大小。记下的大小可能来自另一块屏幕、另一个缩放比例，也可能是旧版本记的（11-23 真机上：恢复出来的窗口底部伸到任务栏下面 115 像素；`window_fit.rs` 里有一条用当时数字写的测试）。
  - 最小大小默认 820×560，屏幕放不下时跟着降（`minimum_within`；例如 1366×768 开 125% 的笔记本），否则系统会把窗口撑回最小大小。建窗口时还不知道它会落在哪块屏幕上（window-state 插件会把它放回上次那块），先按各块屏幕里最小的估一个（`smallest_inner_area`；读数不正常的屏幕不算，拔显示器的那一刻会读到 0×0）。建好之后按窗口实际所在的屏幕和实际的边框再算一次，和估值取小的：窗口之后被拖到更小的屏幕上也缩得下。
  - 贴边、贴靠（Win+←）的窗口不算越界：Windows 上带系统边框的窗口，系统报的外框左、右、下各比看得见的部分多出一圈缩放边，贴靠时这一圈本来就在工作区外面。这一圈 = Windows 报的每边边框宽度减去看得见的边线，边线取缩放比例的整数部分：200% 下真机量到每边 13 像素、边线 2、看不见的 11。别的缩放比例没有实测，按这条规则算出 100% / 125% / 150% / 175% / 225% / 250% / 300% 是 7 / 8 / 10 / 11 / 12 / 14 / 15，和 Qt 按实测值拟合的公式给的数一样。`window_fit.rs` 的 `widen_by_hidden_border` 按这一圈把工作区放宽；不放宽的话，贴好的窗口下次打开会被挪开几个像素。只对带系统边框的窗口生效，Windows 上的主窗口没有系统边框，行为不变。
  - 限制一：上次是最大化的窗口不收，最小大小也停在建窗口时估的值。最大化的大小归系统管，而改最小大小会把它取消最大化（tao 的 `set_min_inner_size` 会按当前大小重设一次窗口，重设时清掉最大化标记）。它取消最大化之后回到的那个大小没有收过，要等下次以普通状态打开。上游对主窗口也是这样。
  - 限制二：只在窗口显示之前收（新建时，以及清理登录数据时建的隐藏窗口第一次显示时）；用户正看着的窗口不动。
  - 限制三：Linux 上只在建窗口时估一次：第一次的大小按主屏幕、最小大小按最小那块屏幕（第一次打开不会比主屏幕大，和以前一样），建好之后不再调整。GTK 窗口还没显示过的时候，tao 报的大小、位置和所在屏幕都是建窗口时的旧值，看不到插件刚恢复的结果，按旧值去收会把恢复出来的大小盖回默认值、最小大小也算不对。所以 Linux 上插件恢复出来的大小和位置原样保留，旧版本记下的过大尺寸不会被收回。这一条是读 tao 和 GTK 源码得出的，没有在 Linux 真机上验证过（目前只出 Windows 安装包）；上游的主窗口在 Linux 上走的是同一条路，可能有同样的问题。
  - 打开和清理控制台窗口一次只做一个（`WINDOW_OPS`）：不排队的话，连点两次「打开」会把还没收好的窗口提前显示出来。
- **关控制台窗口只关它自己**（`lib.rs` 的 `window_handles_own_close`）：不走主窗口的「最小化到托盘 / 退出」。轻量模式不强制关控制台（它是单独的 WebView2 进程，不拖住主界面那组进程）；在控制台里点导入时如果主窗口已被轻量模式销毁，先重建主窗口。
- 窗口打不开时（系统的 WebView 组件出错之类）退回系统浏览器打开，并提示用户。

### 应用里的 LuchiKey 账号（原生界面，改版 P0）

改版方案见 `luchikey/REDESIGN.md`（第五节，风格 D「卡包」，老板 11-25 选定）。外壳（`src/components/luchikey/shell/`）换掉上游的侧栏：窗口底色上，顶部 44px 的标题条（标志、账号胶囊、设置钮、窗口按钮），左边 280px 的钱包栏，右边一张圆角白纸放页面。钱包栏从上到下：会员卡（余额、签到赠送、打码的账号，点了去钱包）→ 充值 / 兑换码 / 每日签到 / 新建 Key 四个快捷操作 → 首页、API Key、钱包、用量 → 接入工具的圆钮（在「更多工具」里显示着的工具，中转站支持的三个排前面；官方账号；更多工具）→ 扩展（技能、MCP、提示词、会话、插件）。进了设置，钱包栏换成设置目录。窗口矮于 730px 时钱包栏换一套紧凑尺寸（`shell.css`），最小的 640 高也不用滚动；窗口窄于 1000 CSS 像素时（界面缩放 110% / 125%、macOS 900 宽）收成 76px 的图标轨（`shell/rail.ts`），白纸多出约 200px，名字在悬停提示和读屏名字里。宽窗口里也能手动收起：标题条应用名旁边的按钮（记在本机 localStorage `luchikey-wallet-collapsed`，下次打开还是收起的）；窗口窄时这个按钮不出现，总是收起。`App.tsx` 只有几处带标注的接入：三个页面、外壳、登录页覆盖层；外壳关着时（测试里）照旧用上游的 `Sidebar.tsx`。

测试环境（`import.meta.env.MODE === "test"`）不启用这层外壳（`edition.ts` 的 `LUCHIKEY_SHELL_ENABLED`）：上游的整机集成测试是按上游的侧栏和默认页写的，继续跑它们才能看住继承来的界面逻辑；外壳自己的测试在 `tests/components/luchikey/`。

- **登录**：没登录、也没点过「先不登录」时整窗盖上登录页（覆盖层，主界面在下面不接收焦点；邮箱 + 密码 + 图形验证码 + 登录协议勾选，开了两步验证的再输 6 位验证码）。验证码一次性，每次失败都换新的；协议取自网关 `/settings/public`（和网页版同一份，按 revision 记住同意过哪一版）。注册、忘记密码在控制台窗口里打开。
- **会话是应用自己的**（`src-tauri/src/relay_account/`），和控制台窗口里网页的会话互不相干：访问令牌只在内存；刷新令牌存系统凭据库（Windows 凭据管理器，目标名 `luchikey-switch-relay:sub2api.luchikey.com`；macOS 钥匙串）；`~/.luchikey-switch/relay-account.json`（0600）只记登录的是谁，不含令牌。前端拿不到任何令牌。
- **刷新**：网关的刷新令牌一次性轮换，所以刷新单飞（持有状态锁），新令牌存好后才放锁；新令牌存不进凭据库时整个忘掉记住的登录（旧令牌已作废，下次启动拿它刷新会被当成重放）。到期前 2 分钟刷新；请求遇到 401 刷新一次再试一次（期间换了账号就不重试，免得替上一个账号发的请求落到新账号上）；刷新被拒就退出登录：401 一律算，400、403 只在带网关原因码时才算（没有原因码的可能是边缘限流或防火墙的页面）；断网、限流、5xx 保留会话，刚失败的结果在半秒内直接给排队的请求，不让它们各等一次超时。
- **请求**：固定 UA `LuchiKeyClient`（避开网关风控里的 `curl/`、`python-` 等）、15 秒超时、不跟随跳转、回应最多 4 MB；兼容网关的三种错误格式（处理函数的 `{code, message, reason}`、认证中间件的 `{code: "TOKEN_EXPIRED", ...}`、限流的 `{error, message}` + `Retry-After`）。新建 Key 带 `Idempotency-Key`。
- **错误给前端的是结构化的** `{kind, reason?, status?, retryAfter?, message}`，前端按 `kind` 显示本地化提示（`src/lib/luchikey/relayErrors.ts`），不直接显示网关原文。
- **首页**：我的工具（三个工具各一块色块：中转站 / 官方的大号切换，正在用的 Key 名，Key 不属于当前账号或额度用完时提示，「配置中转站」「高级设置」）、用量概览（今日花费 / 今日请求 / 累计花费 / 可用 Key 四格，签到赠送和到期；旁边是近 7 天花费的柱状图）。余额和常用操作在钱包栏的会员卡和快捷操作里，首页不重复。近 7 天的图用网关的 `GET /usage/dashboard/trend?granularity=day`（命令 `relay_usage_trend`）：不带日期和时区，网关按自己的时区给截至它「今天」的近 8 天、没用量的日子不给；前端从网关回的 `end_date` 往前数 7 天、缺的补 0（`src/lib/luchikey/spendWeek.ts`），所以「今天」那根柱子和「今日花费」是同一个「今天」，本机时区不同也对得上。图是自己画的（CSS 柱子，不用 recharts），出错只影响图那一块。
- **API Key**：每把 Key 一张卡（卡面按分组的平台上色：Claude 赭红、Codex 石墨、Gemini 蓝；只显示打码的 Key），旁边是名字、状态、正在用于哪些工具、分组 / 可用于 / 今日花费和用得最满的那项限额（90% 起琥珀色，用完橙色），列表最后是虚线的「再加一张 Key」。功能：列表（分组、能接哪些工具、状态、今日花费、限额进度、到期）、新建（选分组、额度、有效期，建好后问用于哪些工具；同一份表单重试用同一个幂等键，超时后再点不会建两把）、「用于…」（只开放分组支持的工具，不支持的说明原因；Antigravity 分组的 Key 请求地址写 `/antigravity`，换成别的分组的 Key 时改回根地址）、复制、编辑（「更多操作 → 编辑…」：名字、分组、启用 / 停用、额度和清零已用、到期日；「更多设置」里是 IP 白 / 黑名单、并发、5 小时 / 1 天 / 7 天的花费上限和清零；只发改了的字段，换到接不了正在用它的工具的分组、或停用正在用的 Key 时先提醒；「同时使用其他分组」可以增删（编辑和新建都有，连主分组最多 20 个，可以筛选；分组变了时连主分组一起发 `group_ids`、主分组排第一——只发 `group_id` 的话网关会把其余分组清掉；已停用或没权限的分组标出来，分组要变时得先去掉它；会接不了正在用它的工具时按全部分组的并集提醒）、一键启用 / 停用（只对启用、停用两种状态；停用正在用的 Key 先确认）、删除（正在被工具用时先警告）。分组 → 工具的规则在 `src/lib/luchikey/keyTools.ts`：Claude Code、Gemini CLI 照控制台「使用密钥」弹窗（其余平台如 deepseek、kimi 都是标准的 Claude Code 配置），Codex 只开放 OpenAI 分组，Grok 分组暂不支持（Claude Code 要另配模型名）。
- **钱包**：大会员卡（余额、签到赠送、打码的账号）、充值、兑换码（钱包栏的「兑换码」快捷操作把光标放进输入框）、我的订单、使用记录（进用量页）、邀请返利、工单（都在应用里）、会员代充（系统浏览器打开商店）；下面是兑换记录。
- **充值（原生）**：钱包栏的「充值」和钱包页的「充值」打开同一个对话框（`wallet/payment/`）。选付款方式和金额（快捷金额、上次的金额和方式记在本机），下面实时算实付（含手续费，几个渠道费率不同时是范围）、优惠（赠送或折扣，模式从 `/payment/config` 取，网页控制台漏了这一步）和到账美元；算法照网关移植在 `src/lib/luchikey/payment.ts`，网关下单时会再算一遍。下单后：支付宝 / 微信的二维码就在对话框里（`relay_qr` 用 qrcodegen 在本机生成点阵，画成黑白 SVG），USDT 给确切金额、收款地址（都能复制）和地址二维码，可以贴交易哈希；只有付款页的方式在系统浏览器打开。应用每 3 秒查一次订单，支付宝 / 微信每 15 秒让网关去渠道主动查一次（最多 6 次），到账了当场提示、刷新余额；对话框关了也会接着盯余额。网关说付了、还在入账（`PAID` / `RECHARGING`）时对话框写「付款成功，正在加到余额里」并接着查到 `COMPLETED`，这时的到账提示交给钱包那边盯余额的，真加上余额时提示一次（直接查到 `COMPLETED` 时由对话框提示，钱包那边不再弹）。取消时网关说其实已付款（`already_paid`）就按已付处理。银行卡（Stripe、Airwallex）要在网页里填卡做 3-D 验证，这两种交给控制台窗口的 `/purchase`。下单回应里的付款信息之后查订单不会再给，所以记在本机（`paymentStore.ts`，到期就丢，USDT 多留 3 小时），「我的订单」里的「继续支付」靠它。
- **我的订单（原生）**：充值记录（全部 / 待支付 / 已完成，筛选记在本机，「加载更多」），待支付的可以继续支付（本机记着付款信息时）或取消，能退的已完成订单（渠道在 `refund-eligible-providers` 里）可以写原因申请退款。
- **每日签到（原生）**：钱包栏的「每日签到」直接打开轮盘（今天签过了按钮显示「今日已签」）：转一次领本周有效的临时余额，本月累计 7 / 15 / 26 天的额外奖励、本周记录、临时余额到期时间都在对话框里；签完刷新会员卡。网关没开签到（501 `CHECKIN_UNAVAILABLE`）时说「签到暂未开放」，别处已经签过（409）时直接显示结果。
- **用量（原生）**：导航的「用量」默认是账户用量（`usage/`，数据来自网关，和网站上一致），标题后的切换换到「本机统计」（上游的用量页，读本机日志；从工具页的「查看用量」进来直接是这一栏）。时间段有快捷范围和自定义日期（最长 366 天，按本机时区，结束日包含当天），Key、模型筛选，「更多筛选」里是分组、请求方式、计费方式、只看 Codex 原生压缩；筛选记在本机（`usageFilters.ts`）。上面是合计（请求、tokens、花费和划掉的标准价、平均耗时、缓存命中），趋势（一天以内按小时，花费 / tokens / 请求）和分布（模型、分组、入口），趋势和模型、分组分布一次请求（`snapshot-v2`）；下面是明细（点一条展开：请求 ID 可复制、tokens 和花费拆分、退款、耗时、IP、客户端）和错误请求（网站开放了才有：类别、状态码、模型筛选，详情里有可能的原因、返回内容和请求 ID）。导出 CSV 和网页控制台的列一样（BOM、防公式注入），一页 1000 条按顺序取、被限流时按网关说的秒数等，最多 10 万条，用 Rust 命令 `relay_save_csv` 弹保存对话框写文件（路径只能是对话框里选的）。这一组接口在网关共用每分钟约 60 次的限流，所以数据 1 分钟内算新鲜、换筛选时先留着旧数据、被限流不自动重试。首页「查看用量明细」、钱包「使用记录」都进这一页。
- **Key 用量**：Key 的「更多操作 › 用量…」看这把 Key 近 30 天每天的花费和合计（网关 `/user/api-keys/:id/usage/daily`，没用量的日子补 0），「在用量页看明细」把用量页的筛选换成只看这把 Key 再过去。
- **公告（原生）**：标题条上的铃铛（未读数，99+ 封顶），点开是公告列表（只看未读、全部已读、刷新；点开一条就算已读，上一条 / 下一条、复制全文）。正文是网关原样给的 Markdown（可能夹着 HTML，网关不清洗），应用自己解析成安全的子集再画（`notices/noticeMarkdown*.ts`，不用 innerHTML、不加依赖）：标题、粗体 / 斜体 / 删除线、代码、列表、引用、表格、链接；HTML 标签不执行（普通标签去掉留字，script / style / iframe 连内容丢掉）；链接只认 http(s)，点了用系统浏览器开、悬停显示主机名；图片不自动加载，显示成「图片：…」，点了在浏览器里看。登录后（和每次启动时），没读过的「弹窗」公告一条条弹出来：「我知道了」标已读，「稍后再看」这次运行里不再弹（打开时焦点在「稍后再看」上，正在打的回车不会误标已读）；别的对话框开着、或者正在输入框里打字时先等着。「复制全文」复制的是看到的纯文字（链接写成「文字 (地址)」）。表格最多 64 列、一篇最多 5000 格（网关不限公告长度，一条恶意公告曾能撑出几千万个格子卡死窗口）。接口 `GET /announcements`、`POST /announcements/:id/read`（网关没有「全部已读」的接口，一条条标，同时最多 4 条；回 404 的当已读）。窗口在前台时 10 分钟看一次。
- **工单（原生）**：账号菜单的「我的工单」、钱包「订单与其他」的「我的工单」（客服回了显示数字）、失败请求详情的「提交工单」、我的订单里的「开票 / 售后」「问题反馈」都开同一个对话框（`support/`）：列表（全部 / 未关闭 / 已回复 / 已关闭，筛选记在本机，「有新回复」红点，「未关闭 N / 最多 M 张」）、提交（管理员配的提交须知、分类必选、标题 100 字 / 正文 5000 字按码位数算、贴了 `sk-` 开头的 Key 或登录令牌时提醒、未关闭到上限时不能提交）、对话（我 / 客服的气泡，只有 http(s) 链接可点，Ctrl/⌘+Enter 发送，关闭要确认，关了能重新打开，开着时 30 秒刷新一次）。从失败请求、订单过来时直接进「提交工单」，模型 / 状态码 / 请求 ID 或订单号 / 金额 / 付款方式都预先填好（网页控制台从订单过来时正文会丢，这里没这个问题）。网关关了工单（公开设置 `support_ticket_enabled`，或接口回 `SUPPORT_TICKET_DISABLED`）时各处不显示入口。
- **Key 风险提醒**：API Key 页上方的琥珀色卡片：网关后台扫到同一把 Key 短时间里从多个 IP 来（`/user/key-risks`），列出涉及的 Key、最近一次时间、已提醒几次；每把 Key 旁边有「停用这把 Key」（走页面原来的停用，在用的先确认）和「编辑…」（改 IP 白名单等）；「我已知晓」要再确认一次，只停掉这条的后续邮件提醒，风险本身不会因此解除（卡片里写明了）。有提醒的 Key 那一行有「风险」标记。知晓过、但网关那边还没处理掉的提醒照样列着（写「已知晓」、标记变灰），不会因为点了知晓就看着像没事了；已经删掉的 Key 标「已删除」。网关没有这项功能（404）时整块不显示；最多往前翻 5 页（每页 50 条事件）。
- **邀请返利（原生）**：钱包「订单与其他」的「邀请返利」（网关公开设置 `affiliate_enabled` 开着才有）：邀请码和邀请链接（`https://sub2api.luchikey.com/register?aff=邀请码`，和控制台的写法一样）、复制、复制分享文案、链接的二维码（本机生成），返利比例、已邀请、可转入余额、冻结中、累计返利，最近 100 位被邀请的人（邮箱网关打过码）。「转入余额」先确认，可转的一次全部转入（网关没有最低额、手续费，也不能只转一部分；用户这边不能提现，界面不写「提现」）。
- **兑换记录**：钱包页最下面，每页 20 条、「加载更多」：类型（余额、并发、订阅、邀请码、返利转入、管理员调整）、带正负号的数（订阅写天数和分组）、时间、码只露前 8 位（可以复制整串）、管理员备注。兑换成功、转入返利、点「刷新」后都会重新取。
- **会员代充**：钱包里的「会员代充」用系统浏览器打开商店 `https://shop.luchikey.com/`（另一个系统，控制台里也是写死的这个地址），旁边提示「已有兑换码？在上面兑换」。
- **退出登录**：先清本机（内存、凭据、索引），再请网关注销这次的会话，同时清掉控制台窗口的网页登录（不弹出控制台窗口）。已配置给工具的 Key 不受影响。登录、登录失效、退出时都丢掉缓存里的账号数据，换账号后不会看到上一个账号的余额和 Key。
- **控制台窗口的登录是另一份**（P1 才做免登录）：在应用里登录时会清掉控制台窗口里的网页登录，免得窗口里留着别的账号、充值充到那个账号上；所以登录后第一次打开充值页要在控制台窗口里再登录一次。没在应用里登录的用户可以在「设置 › 关于」里点「退出控制台登录」。
- **冒烟测试**：设了 `CC_SWITCH_TEST_HOME`（隔离的主目录）时，`LUCHIKEY_RELAY_ORIGIN` 可以把账号请求指到本机回环地址上的模拟网关（别的地址一律不认，正式使用不受影响）；`LUCHIKEY_CONSOLE_OPEN_LOG` 指向这个主目录里的一个文件时，控制台窗口本该交给系统浏览器的地址只记到这个文件里、不真的打开（验证链接时不会在桌面上弹浏览器；`smoke-console-links.mjs`）。脚本在 `C:\Users\luchi\luchikey-backup\luchikey-switch-account-20261123\smoke-scripts\`（`mock-gateway.mjs`、`smoke-client.mjs`）。
- **样式**：主题覆盖层 `src/components/luchikey/theme.css`（风格 D）在 `index.css` 之后引入，只覆盖变量、只加 `lk-` 开头的类：字体（Plus Jakarta Sans、JetBrains Mono，OFL 许可，文件随应用打包在 `src/assets/fonts/`，中文仍用系统字体）、D 的设计变量（`--lk-*`，浅色 / 深色两套）和上游变量的映射。组件套件在 `src/components/luchikey/kit/`（会员卡、Key 卡面、胶囊按钮、分段切换、额度条……只管样子、不取数据）。上游页面靠 `reskin.css` 换皮（规则都在 `:root[data-lk-shell="on"]` 下，只在外壳开着时生效；部分规则用 `:has()`，老的 Linux WebKitGTK 不认，那里保持上游的样子）。例外是接入工具页里 CSS 做不出来的几处，在上游组件里加了只在外壳里生效的小分支（判断用 `AppPageHeader.tsx` 的 `useInLuchiKeyShell()`，测试里外壳关着、照旧是上游的样子）：页头标题下一行「接入工具」（`shellSubtitle`）、列表上方的「供应商 N」和最后一行虚线「添加自定义供应商」（`ProviderList.tsx`，和页头的「添加供应商」是同一个入口）、46px 的供应商图标（`ProviderIconBox` 的 `size`）、直连页带字的「启用」（`ProviderCardActions.tsx`）。合并上游时这几个文件要留意。上游的「直连」模式色跟主色走，路由的青绿、聚合的紫不动。

### 网页控制台的功能做进应用（11-24 老板要求，分批做）

老板：应用本来就登录了，所有操作都要在应用里完成、比网页更方便直观，不要再让用户开网页。盘点和分批计划在 `luchikey/REDESIGN.md` 第九节。做法：

- **网关调用白名单**（`src-tauri/src/relay_account/endpoints.rs`，命令 `relay_call`）：除了 `api.rs` 里有类型的几个，其余用户接口都按名字从这张表里调；路径参数（`{id}` 正整数、`{trade}` 订单号）、查询参数（每个接口列出的那几个、≤200 字、不含控制字符）、请求体（JSON 对象、≤32 KB；不收请求体的接口给了就拒）都在 Rust 里检查，不合规的请求不发出去；令牌照旧只在 Rust 里。回应原样（信封里的 `data`）交给前端，前端每个接口用 zod 校验并换成 camelCase（`src/lib/api/relayGateway.ts` 和 `relayCheckin.ts`、`relayPayment.ts`、`relayKeyEdit.ts`），对不上时按 `unexpectedResponse` 报。加新接口：表里加一行，`tests.rs` 的模拟网关上测一遍，前端加 schema。
- **二维码**（`relay_account/qr.rs`，命令 `relay_qr`）：qrcodegen（MIT、无依赖，老板 11-24 同意下载），中等纠错，回点阵的 SVG 路径；前端 `wallet/payment/QrCode.tsx` 画成白底黑格（对比度主题里也不反色）。
- **第 1 批已做**：充值、我的订单、每日签到、Key 编辑与启停（见上面几条）。
- **第 2 批已做**：账户用量页、Key 用量、Key 的其他分组（见上面几条）。
- **第 3 批已做**：公告、工单、Key 风险提醒、邀请返利、兑换记录、会员代充（见上面几条）。没做的：网页控制台铃铛里的「待抽奖」（抽奖在第 6 批）；返利功能被关掉、手上还有可转额度的用户在应用里没有入口转（要不要给入口等老板定）。没做的：明细里 IP 的归属地查询、表格列的显示设置（应用里是卡片行，用不着）、订阅计费筛选（线上没开订阅）；流量记录在第 6 批。钱包栏、钱包页、Key 页上的这几个入口改成应用里的对话框，不再打开控制台窗口（银行卡付款除外）；控制台窗口本身还在，别的页面照旧从那里打开。
- **第 4 批已做**：账户与安全（资料修改与本机裁剪头像、改密码、绑定/更换登录邮箱、退出所有设备、余额提醒总开关/阈值/多邮箱验证、两步验证开启/关闭/重新生成恢复码并防入剪贴板历史、通行密钥列表/改名/删除、QQ 群绑定轮询确认、安全触发记录与限流状态、联系客服卡片）与原生登录流扩展（应用内注册含邀请码/优惠码与后缀规则、忘记密码与重设链接粘贴）。
- **第 5 批已做**：订阅（会员卡上的多周期用量条、续费/新购下单与支付续单、平台可用额度限制 `platformQuotas`、首页到期/额度用尽提醒、Key 订阅/过期标识与用量 `billing_type` 筛选）、模型价格（按分组 / 按模型、个人折后倍率、广场只读模式、`USD/CNY` 币种切换与 `Keys` 页个人倍率展示）、服务状态（自适应 `V2` / `V3` / `V1`、首页状态行/工具健康点/标题条红黄点/异常横幅与 `Pelican` 浏览器外链）、生图与对话工作室免密一键进入（一次性 `handoff` 换票码仅在 Rust 内存拼接系统浏览器跳转、自动管理的 Key 列表折叠及停用/删除确认提醒）、MCP 连接与 OAuth 授权（统一 MCP 服务一键写入、Codex `oauth_resource` 自动注入、`loopback` 回调授权确认、未投递自动撤销与已授权列表撤销）；并顺带纳入 Key 实时并发/排队标签、OpenAI 默认服务档位 / Fast Mode（`default` / `priority` / `ultrafast`）与关于页动态文档链接及使用教程入口。
- **冒烟用的模拟网关**（`luchikey-backup\…\smoke-scripts\mock-gateway.mjs`，不在仓库里）补了签到、充值、订单、改 Key；`GET /api/v1/__pay/<订单号>` 把一笔订单标成已付款（模拟渠道回调）。

### 名字

- **品牌名是「LuchiKey」**（标题条、托盘、窗口标题、登录页）。改版前显示的是「LuchiKey Switch」。
- **句子里怎么称呼本应用，按语言分**（`src/i18n/brand.ts`）。中转站——服务本身、供应商卡片——也叫 LuchiKey，上游文案里的 `CC Switch` 如果一律换成品牌名，「LuchiKey 读取本机的会话记录」「请求不再经过 LuchiKey」这类句子就分不清说的是应用还是中转站（后一句在卡片也叫 LuchiKey 时还自相矛盾）。所以：
  - 简体、繁体：加载语言包时把 `CC Switch` 换成「本应用」「本應用程式」（`APP_NAME_IN_TEXT`），并去掉它和汉字之间的空格；要露品牌名的几处（`app.title`、首次启动说明的标题、请求头示例值）单独写成「LuchiKey」。
  - 英文：换成「LuchiKey」，有歧义的十来句单独改写成 this app（`ENGLISH_APP_WORDING`；测试会检查这些键在上游的 en.json 里还在、占位符一致，上游改了原文时照着重写）。
  - 其余语言：换成「LuchiKey」。德语语言包里的复合词（`CC-Switch-Ordner`）换成 `LuchiKey-Ordner`；土耳其语接在名字后面的词尾 `'te / 'ten / 'teki` 换成 `'de / 'den / 'deki`。
- **源码里写死的字符串**（托盘、错误提示等）由 `luchikey/rebrand.mjs` 一律换成「LuchiKey」，脚本也会把以前写的「LuchiKey Switch」收敛过来。同时提到应用和供应商的三句是手改的，不用应用名（`proxy/handlers.rs` 的 413 提示、`mode/stack.rs` 的两句聚合模型提示，带「LuchiKey 版」注释；土耳其语托盘菜单的词尾同理）。合并上游时这几行要保留本版本的写法。
- **这些地方仍然是 `LuchiKey Switch` / `luchikey-switch`，不要改**（改了会和已安装的版本对不上）：
  - 安装包和开始菜单的名字（`tauri.conf.json` 的 `productName`）：NSIS 安装器按它定安装目录和卸载项，改了的话旧版本不会被覆盖，会并排装成两个。要不要在正式发布前改成「LuchiKey」由老板定；
  - 开机自启的注册名（`src-tauri/src/auto_launch.rs`，`rebrand.mjs` 的 `LEGACY_NAME_FILES`）；
  - 数据目录 `~/.luchikey-switch`、应用标识 `com.luchikey.switch`、可执行文件 `luchikey-switch.exe`、凭据名 `luchikey-switch-relay:*`、同步目录 `luchikey-switch-sync`；
  - 源码里机器之间用的写法 `LuchiKey-Switch`（下载技能、取图标时的 User-Agent，崩溃日志的标签；语言包里带连字符的写法是德语的界面文案，见上）；
  - 仓库名和这些文档里的项目名。

## 本版本新增的文件

| 文件 | 内容 |
|---|---|
| `src-tauri/src/edition.rs` | 后端的品牌常量：深链接协议、官网地址、是否自动更新、中转站旧的 Codex 分组名 |
| `src-tauri/src/codex_history_migration/relay.rs` | 中转站旧分组的会话迁移；等 Codex 退出后再迁的后台调度 |
| `src-tauri/src/codex_history_migration/running.rs` | 看 Codex 有没有在运行（Windows 用进程快照，macOS / Linux 用 `ps`） |
| `src-tauri/tests/integration/luchikey_switching.rs` | 用户场景的端到端测试：三个工具中转站 → 官方 → 中转站 |
| `src-tauri/src/ipc_guard.rs` | 应用命令只许应用自己的页面调用（控制台窗口等远程网页一律拒绝） |
| `src-tauri/src/relay_console/` | 控制台窗口：单独的数据目录、导航规则（`policy.rs`）、导入链接转给导入流程 |
| `src-tauri/src/commands/relay_console.rs` | `open_relay_console`、`clear_relay_console_data` 两个命令 |
| `src/lib/luchikey/console.ts`、`src/lib/api/relayConsole.ts` | 打开控制台某一页（打不开时改用浏览器）、退出控制台登录 |
| `src-tauri/src/relay_account/` | 应用自己的 LuchiKey 账号会话：请求与错误解析（`client.rs`）、凭据库（`secrets.rs`）、会话与刷新（`session.rs`）、登录（`auth.rs`）、账户接口（`api.rs`）、白名单调用（`endpoints.rs`）、工作室换票跳转（`studio.rs`）、MCP loopback 授权（`mcp.rs`）、模拟网关测试（`tests.rs`） |
| `src-tauri/src/commands/relay_account.rs` | `relay_*` 命令（状态、协议、验证码、登录、两步验证、退出、首页统计、Key、分组、花费、兑换） |
| `src/lib/api/relayAccount.ts` | 上面这些命令的前端封装和类型 |
| `src/components/luchikey/{account,login,home,keys,wallet,shell,kit}/` | 账号状态、登录页、首页、API Key、钱包、外壳（标题条 + 钱包栏）、组件套件 |
| `src/i18n/luchikeyClient.ts` | 客户端界面的文案（简体、繁体、英文） |
| `src/config/edition.ts` | 前端的品牌常量、中转站卡片的内容、预设过滤规则 |
| `src/i18n/brand.ts` | 加载语言包时把应用名、数据目录名换掉；本版本新增的文案 |
| `src/lib/luchikey/relay.ts` | 识别 Key、配置中转站、切换的逻辑 |
| `src/components/luchikey/` | 切换条、配置弹窗、关于页 |
| `luchikey/rebrand.mjs` | 把源码里写死的应用名、数据目录名换掉（见下） |
| `luchikey/docker/` | 编译和测试用的容器 |
| `luchikey/brand/` | 图标的原图 |

对上游文件的改动都带 `LuchiKey 版` 字样的注释，`git grep "LuchiKey 版"` 能全部找出来。

## 编译和测试

不需要在本机装 Rust 或 Visual Studio，都在容器里做。需要 Docker。

```bash
# 建镜像（一次）
docker build -t luchikey-switch-build:1 -f luchikey/docker/Dockerfile luchikey/docker

# 后端测试
bash luchikey/docker/run.sh 'cargo nextest run --manifest-path src-tauri/Cargo.toml --profile ci'

# Windows 安装包（输出到 LUCHIKEY_OUT_DIR）
LUCHIKEY_OUT_DIR=/c/Users/me/luchikey-switch-dist bash luchikey/docker/build-windows.sh
```

镜像里的 cargo-nextest、Node.js、pnpm 是固定版本，下载后核对 SHA-256。升级时改 `Dockerfile` 开头的 `ARG`，版本号和 SHA-256 一起改。

前端测试在本机跑（需要 Node 20+ 和 pnpm）：

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test:unit
```

内存紧张时限制并发：`pnpm vitest run --minWorkers=1 --maxWorkers=4`（只给 `--maxWorkers` 会报 minThreads 冲突）。别和容器里的后端测试同时跑。

满负载时上游的 `tests/components/IconPicker.test.tsx` 偶尔超时（它等按钮出现只等 1 秒），单独跑能过。

容器里以 root 运行，有 4 个上游测试靠「目录不可读 / 不可写」制造失败，root 下不成立，会一直失败，和本版本的改动无关：

- `services::skill::tests::mcode_skill_update_can_retry_after_native_directory_write_failure`
- `services::skill::tests::migrate_storage_reports_skills_an_app_could_not_relink`
- `session_manager::search::tests::unreadable_session_directory_preserves_index_until_successful_scan`
- `import_export_sync::export_sql_returns_error_for_invalid_path`

### 在隔离的目录里试用

设 `CC_SWITCH_TEST_HOME` 后，应用把它当成用户主目录，不会碰真实的 `~/.claude`、`~/.codex`、`~/.gemini`。再设 `LUCHIKEY_EDITION_DEFAULTS=1`，才会像真实的首次启动那样套用本版本的默认设置（测试里默认不套用，见 `settings.rs` 的 `edition_defaults_apply_on_load`）。

```powershell
$env:CC_SWITCH_TEST_HOME = "C:\Users\me\luchikey-switch-sandbox"; $env:LUCHIKEY_EDITION_DEFAULTS = "1"; & ".\luchikey-switch.exe"
```

## 合并上游的新版本

```bash
git fetch upstream --tags
git merge v4.0.40          # 换成要合并的版本
```

冲突的处理：

1. 只是应用名或数据目录名不同的行（`CC Switch` / `LuchiKey`、`.cc-switch` / `.luchikey-switch`）：取上游那边，合并完跑一次 `node luchikey/rebrand.mjs`，脚本会重新改好。名字长度和上游不一样，有些行的换行会变，所以接着跑 `cargo fmt --manifest-path src-tauri/Cargo.toml` 和 `pnpm format`。`node luchikey/rebrand.mjs --check` 可以确认没有漏掉的。
2. 带 `LuchiKey 版` 注释的地方：保留本版本的改动，再把上游的改动合进去。
3. 三个预设文件（`src/config/{claude,codex,gemini}ProviderPresets.ts`）：LuchiKey 的预设必须留在数组最后一个。预设的 id 带数组下标，放在前面会让后面的全部错位。`tests/config/edition.test.ts` 会检查。
4. `src-tauri/tauri.conf.json`、`package.json`、`src-tauri/Cargo.toml` 的版本号：用本版本自己的，不跟上游。
5. `src-tauri/src/lib.rs` 的 `.invoke_handler(ipc_guard::guard(tauri::generate_handler![...]))`：上游往列表里加命令时只合并列表本身，外面这层 `ipc_guard::guard` 不能丢，否则控制台窗口里的网页又能调用全部应用命令。`ipc_guard` 里有个测试直接查 `lib.rs` 的源码（`lib_rs_keeps_the_guard_around_the_generated_handler`），这一层丢了它会失败。上游如果哪天给应用命令写了 ACL 清单（`build.rs` 里的 `AppManifest`），再评估这层还要不要。

合并后把 `src/config/edition.ts` 里的 `upstreamVersion` 改成新的上游版本，然后跑一遍全部测试。

上游如果改了 Codex 的会话分组方式（`codex_history_migration.rs`、`live/project/codex.rs`），要重新确认「切换后会话还能继续」这件事。

## 构建与分发状态

- **跨平台工作流**：[luchikey-release.yml](../.github/workflows/luchikey-release.yml) 覆盖 Windows x64（MSVC 安装版 / MSI / 便携包）与 macOS（Apple Silicon & Intel `.dmg` / `.app.tar.gz`）；Linux `.deb`/`.rpm` 已在 `tauri.conf.json` 与 `tauri.linux.conf.json` 补齐包依赖与主窗口标题配置，待后续按需接入 Linux 构建产物。
- **品牌资源**：Windows/macOS 托盘图标与 144 DPI macOS DMG 背景图已全部通过 [generate-brand-assets.mjs](scripts/generate-brand-assets.mjs) 定制生成。
- **Windows 本地发布**：支持在 GZ033 上通过 `x86_64-pc-windows-gnu` 交叉编译，或通过 GitHub Actions MSVC Runner 原生构建；签名、静态下载页渲染与发布校验统一由 `luchikey/scripts/` 维护。
- **自动更新与静态下载页**：`SELF_UPDATE_ENABLED` / `selfUpdateEnabled` 已开启，应用内更新清单与独立下载页统一部署于 `https://static.luchikey.com/luchikey-switch/`（`DOWNLOAD_URL` / `downloadUrl` 同步指向该入口）。
- **浏览器里的控制台导入按钮。** 在应用里的控制台点「导入到 CCS」已经直接导入本应用。用户在系统浏览器里打开的控制台仍生成 `ccswitch://` 链接，只有装了上游 CC Switch 才会响应；要让它唤起本应用，把协议名换成 `luchikey://`（网关前端 `frontend/src/utils/ccswitchImport.ts`，要发网关），其余参数不用动。
- **改版 P0 还没做完的**（见 `luchikey/REDESIGN.md`）：安装包和开始菜单的名字还是「LuchiKey Switch」（见「名字」一节，等老板定）；「有新版本」提示（要先定版本信息放在哪）；`RelaySetupDialog` 改用共用的 `useApplyRelayKey`；托盘菜单加「打开充值」等入口（现在只是把名字换成了「LuchiKey」）。
- **控制台窗口和主界面在同一个进程、同一套 Tauri 运行时里。** 这带来两类问题，上面已经兜住能兜的，根子还在：
  - 插件的页面脚本会注入控制台窗口（见「补上插件脚本在这个窗口里弄坏的东西」）。链接和 `confirm` / `alert` 已经补上，但 `confirm` 是拿 `prompt` 顶替的（多一个输入框），以后新加的插件也可能再带来别的。
  - 应用命令（`ipc_guard`）和插件命令（capability）控制台里的网页都调不了，但 Tauri 有一个不受权限检查的内部命令 `plugin:__TAURI_CHANNEL__|fetch`（`tauri` 2.10.3 的 `webview/mod.rs` 里写着 v3 才去掉这个例外）：任何拿得到 IPC 的页面都能按编号取走「通道」里排队的数据，编号是全局顺序号。本应用里正常走通道的大块数据只有「会话」页分块读取的对话记录（`stream_session_messages`）。也就是说，控制台的网页要是被人植入了脚本（网关前端或静态资源被攻破），在用户正好打开会话页的那一刻，它有机会抢到几块本机的对话记录。前提很苛刻，应用里也拦不了。
  - 彻底的解法只有一个：把控制台窗口放到单独的进程里（用同一个可执行文件加参数启动，只建这一个窗口，不注册任何插件、不加载任何应用状态）。那样没有插件脚本，`confirm` / `alert` 和链接都是浏览器原样，通道里也没有东西可取，`page_fixes.js` 可以删掉。这是一次结构调整，要在真机上验证进程启动、窗口切换和退出清理，还没做。
- **Stripe / Airwallex 付款在这个窗口里走不完，线上启用这两个渠道之前要先解决。** 按前端源码走一遍（没有用真实订单试过）：桌面端选 Stripe 渠道的支付宝，付款页 `window.open('/payment/stripe?...&method=alipay')`，这里在控制台窗口里原地打开，替换掉原来轮询订单的付款页；中间页随即由 Stripe.js 把整页跳到 Stripe / 支付宝的外部地址，这次跳转按规则交给系统浏览器，窗口里的跳转被取消。结果是付款在浏览器里能走完，控制台窗口却停在「正在跳转」的中间页上（带 `method` 的中间页没有返回按钮；从主界面再点一次带路径的入口可以把窗口带走）。Airwallex 的整页跳转同理。修法二选一：窗口遇到这种跳转后回到 `/payment/result?...` 继续轮询，或者让这类付款跳转留在窗口里完成。前端里还有一个没被任何页面引用的 `StripePaymentInline`，它开 `/payment/stripe-popup` 并靠 `window.opener` 回传，在没有第二个窗口的这里同样走不通。
- **少数「另开一页去管理」的站内链接会替换当前页。** 管理后台弹窗里有几处 `target=_blank` 的站内链接（新建 / 编辑账号弹窗里的「上游渠道」「自动配置」「Token Guard」，渠道监控设置里的 `/monitor`），本意是另开一页对照着改。这个窗口不开第二个窗口，这些要登录的页面只能在本窗口里打开，于是整页跳走，弹窗里填了一半的内容就没了（修好链接之前，这些链接点了没反应）。彻底解决要等控制台窗口能开真正的新窗口（上面单独进程那一项）；在那之前，管理后台里这类要来回对照的操作建议在浏览器里做。
- **GitHub / Google 登录（P1）。** 现在只能邮箱 + 密码；用第三方注册的用户用注册时设的密码登录（登录页有提示）。
- **Google 登录。** Google 可能不允许在内嵌的 WebView 里登录（提示浏览器不安全）。用 GitHub / Google 注册的账号在注册时设过密码，可以用邮箱 + 密码登录；或者在系统浏览器里用控制台。上线前要用真实的 Google 账号试一次。
- **支付页。** 第三方的付款页（支付宝、收银台等）交给系统浏览器打开，控制台窗口留在订单页上等结果；付款后回到控制台窗口即可（Stripe / Airwallex 除外，见上）。浏览器里如果没登录控制台，以付款页自己的提示为准。
- **其他工具的预设。** OpenCode、Grok Build 等默认隐藏，打开后没有 LuchiKey 预设，要用「自定义配置」。
