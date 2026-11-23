# LuchiKey Switch

给 LuchiKey 中转站用户的桌面工具：在中转站和官方账号之间一键切换 Claude Code、Codex、Gemini CLI，切换前后本地会话照常可用。

基于开源项目 [CC Switch](https://github.com/farion1231/cc-switch)（MIT License，Copyright (c) 2025 Jason Young）v4.0.39。根目录的 `LICENSE` 必须保留。

这个目录放本版本自己的东西；上游的文件尽量少改，方便以后合并上游的新版本。

## 和上游的区别

| 方面 | 上游 CC Switch | LuchiKey Switch |
|---|---|---|
| 应用名、图标 | CC Switch | LuchiKey Switch，图标是中转站的 logo |
| 数据目录 | `~/.cc-switch` | `~/.luchikey-switch`（两个应用可以装在同一台电脑上，互不影响） |
| 应用标识 | `com.ccswitch.desktop` | `com.luchikey.switch` |
| 深链接协议 | `ccswitch://` | `luchikey://`，参数格式完全相同；也能解析 `ccswitch://` 链接，但系统里只注册 `luchikey` |
| 添加供应商的预设 | 上百个第三方服务 | 只列官方登录和 LuchiKey；别家服务用「自定义配置」手动添加 |
| 主页面显示的工具 | 十几个 | 默认只显示 Claude Code、Codex、Gemini CLI，其余在「应用」页打开 |
| 一键配置 | 无 | 工具页面顶部的切换条：粘贴 API Key，自动识别能用于哪些工具，建好卡片并切过去 |
| Codex 会话 | 「统一 Codex 会话历史」默认关 | 默认开，并迁入已有的官方会话；另外把中转站控制台写过的分组（`OpenAI`、`sub2api`、`luchikey`）并进来 |
| 自动更新 | 走上游的发布通道 | 关闭（上游的安装包是 CC Switch）。新版本从官网获取 |
| WebDAV / S3 同步的默认目录 | `cc-switch-sync` | `luchikey-switch-sync`（不和上游的同步数据混在一起；已经填过的不改） |
| 版本号 | 4.0.39 | 自己编号，从 1.0.0 起 |

### 为什么要迁移 Codex 会话

Codex 桌面版 26.1103（CLI 0.167）起，一个会话记着它创建时的 provider id，和当前配置里选中的不一致就只能看、不能继续，`codex resume` 也只列当前这组。

- 官方账号的会话记在内置的 `openai` 下。
- 本应用把所有第三方写成 `custom`。
- 中转站的老用户照控制台的说明手工配置，会话记在 `OpenAI`（一键配置脚本，注意大写）、`sub2api`（旧导入链接）或 `luchikey`（教程里的并存方案）下。

不处理的话，装上本应用切一次，原来的会话就全被锁住。所以：

1. 「统一 Codex 会话历史」默认开：官方卡也用 `custom` 这个 id 运行（认证仍走官方登录），官方会话迁进 `custom`。迁移前备份到 `~/.luchikey-switch/backups/codex-official-history-unify-v1/`，在设置里关掉开关时可以按备份还原。这是上游已有的功能，只是改了默认值。
2. 新增 `src-tauri/src/codex_history_migration/relay.rs`：把上面三个中转站旧 id 下的会话迁进 `custom`，备份在 `~/.luchikey-switch/backups/codex-relay-history-provider-migration-v1/`。大小写精确匹配，不会碰官方的 `openai`。
3. 两个迁移在启动时跑，也在每次切换 Codex 之后跑（主界面、托盘、导入时勾了「启用」的深链接），打开「统一会话历史」开关时也跑。上游只在启动和打开开关时跑。
4. **Codex 开着的时候不迁。** Codex 一直开着当前会话的文件往后追加，迁移要替换会话文件（写临时文件再改名），替换后它再写的内容就丢了。所以迁移在后台等所有 Codex 进程退出（每 10 秒看一次，最多等 12 小时，等不到就留到下次启动或切换；迁的时候又来了请求，迁完再按新配置跑一轮），再动文件（`codex_history_migration/running.rs` 查进程）。看不出有没有在运行时照上游的做法直接迁。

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

## 本版本新增的文件

| 文件 | 内容 |
|---|---|
| `src-tauri/src/edition.rs` | 后端的品牌常量：深链接协议、官网地址、是否自动更新、中转站旧的 Codex 分组名 |
| `src-tauri/src/codex_history_migration/relay.rs` | 中转站旧分组的会话迁移；等 Codex 退出后再迁的后台调度 |
| `src-tauri/src/codex_history_migration/running.rs` | 看 Codex 有没有在运行（Windows 用进程快照，macOS / Linux 用 `ps`） |
| `src-tauri/tests/integration/luchikey_switching.rs` | 用户场景的端到端测试：三个工具中转站 → 官方 → 中转站 |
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

1. 只是应用名或数据目录名不同的行（`CC Switch` / `LuchiKey Switch`、`.cc-switch` / `.luchikey-switch`）：取上游那边，合并完跑一次 `node luchikey/rebrand.mjs`，脚本会重新改好。新名字更长，有些行会超出格式化工具的行宽，所以接着跑 `cargo fmt --manifest-path src-tauri/Cargo.toml` 和 `pnpm format`。`node luchikey/rebrand.mjs --check` 可以确认没有漏掉的。
2. 带 `LuchiKey 版` 注释的地方：保留本版本的改动，再把上游的改动合进去。
3. 三个预设文件（`src/config/{claude,codex,gemini}ProviderPresets.ts`）：LuchiKey 的预设必须留在数组最后一个。预设的 id 带数组下标，放在前面会让后面的全部错位。`tests/config/edition.test.ts` 会检查。
4. `src-tauri/tauri.conf.json`、`package.json`、`src-tauri/Cargo.toml` 的版本号：用本版本自己的，不跟上游。

合并后把 `src/config/edition.ts` 里的 `upstreamVersion` 改成新的上游版本，然后跑一遍全部测试。

上游如果改了 Codex 的会话分组方式（`codex_history_migration.rs`、`live/project/codex.rs`），要重新确认「切换后会话还能继续」这件事。

## 还没做的

- **macOS、Linux 安装包。** 目前只出 Windows 的。macOS 的托盘图标（`src-tauri/icons/tray/macos/`）和 DMG 背景图还是上游的。
- **Windows 安装包是 GNU 工具链交叉编译的**，上游正式发布用的是 MSVC。功能一样，安装目录里多一个 `WebView2Loader.dll`。要和上游一致，在 GitHub Actions 的 Windows 机器上编译。
- **代码签名。** 安装包没有签名，Windows 会弹 SmartScreen 提示。
- **自动更新。** 要用的话需要：自己的发布地址、一对签名密钥（`pnpm tauri signer generate`），填进 `tauri.conf.json` 的 `plugins.updater`，把 `bundle.createUpdaterArtifacts` 改回 `true`，再把 `edition.rs` 的 `SELF_UPDATE_ENABLED` 和 `edition.ts` 的 `selfUpdateEnabled` 改成 `true`。
- **下载页。** `DOWNLOAD_URL` / `downloadUrl` 暂时指向官网首页。
- **控制台的导入按钮。** 中转站控制台的「导入到 CC-Switch」现在生成 `ccswitch://` 链接，要让它唤起本应用，把协议名换成 `luchikey://`（网关前端 `frontend/src/utils/ccswitchImport.ts`），其余参数不用动。
- **其他工具的预设。** OpenCode、Grok Build 等默认隐藏，打开后没有 LuchiKey 预设，要用「自定义配置」。
