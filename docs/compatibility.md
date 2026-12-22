# Compatibility and acceptance / 兼容与验收

## v0.3.1 prerelease / 预发行版

[Release](https://github.com/SunS1eep1ng/codex-phone/releases/tag/v0.3.1) · [Windows and Android CI](https://github.com/SunS1eep1ng/codex-phone/actions/runs/51026061960) · `25925b3`

All three public downloads matched the local SHA-256 hashes. The downloaded Setup passed `--self-test`. The APK passed v2 and v3 signature checks with the previous project certificate. 三份公开下载件与本地 SHA-256 一致，下载的安装程序通过隔离自检，APK 通过原项目证书验签。

| Environment / 环境 | Verified locally / 本地验证 |
| --- | --- |
| Windows 11 x64 | 187 Node tests and 50 panel checks. Packaged install, upgrade, rollback, shortcuts, gateway, mock pairing and cleanup passed in isolation. 隔离安装、更新、回退、快捷方式、网关、模拟配对与清理通过 |
| Codex Desktop 26.1215.5372.0 | Read-only list, history and pending request checks. Observed native file-change events and live command, tool, agent and reply labels through an isolated loopback gateway. 原生会话列表、历史和待办只读检查通过，观察到文件改动事件，独立回环网关收到命令、工具、子代理和回复进度 |
| Interaction adapter / 交互适配 | Simulated synchronous and asynchronous answers, same-thread dispatch, stale and duplicate submissions, cancellation, cross-thread updates, lost acknowledgements and approval scopes. 模拟问答、同会话续接、过期、重复、撤销、跨会话提醒、确认丢失与审批范围 |
| Mobile UI / 手机界面 | Built UI, real loopback gateway and simulated desktop in Chromium at 320, 390 and 430 CSS pixels and WebKit at 390. Cross-thread form, drafts, approval, desktop resolution and progress passed. 编译后界面与本机网关联测，覆盖跨会话答题、草稿、审批、电脑先答和进度 |
| Android | versionCode 9, min API 26, target API 35, same project signing certificate. JVM pairing, QR, recovery and image tests passed. 公开版原签名，配对、扫码、重连和图片存储通过 JVM 检查 |

**Pending hardware checks** — Physical phone upgrade, real questions and approvals in an active Desktop thread, live mobile data and the deployed relay. The Windows installer has no Authenticode signature. Alerts are foreground only.

**待实机验证**　手机覆盖安装、真实桌面问答和审批、移动网络与实际中继。Windows 安装程序未做 Authenticode 签名。提醒在应用前台生效。

## v0.3.0 prerelease / 预发行版

[Release](https://github.com/SunS1eep1ng/codex-phone/releases/tag/v0.3.0) · [Windows and Android CI](https://github.com/SunS1eep1ng/codex-phone/actions/runs/50807763910) · `6abee36`

All three public downloads matched the staged files byte for byte. The downloaded Windows installer passed `--self-test`. The Android v2 and v3 signatures matched the project certificate. 三份公开下载件与本地文件逐字节一致，下载的安装程序通过隔离自检，APK 签名证书与上一版一致。

| Environment / 环境 | Verified locally / 本地验证 |
| --- | --- |
| Windows 11 x64 | 152 Node tests, 50 WPF checks. The packaged installer passed isolated installation, upgrade, injected rollback, menu, gateway, pairing and cleanup with a simulated Desktop. 隔离安装、升级、故障回退、菜单、网关、模拟配对与清理通过 |
| Codex Desktop 26.1215.5372.0 | Read-only native thread list and same-thread history passed. 原生会话列表和历史只读检查通过 |
| Relay and cache / 中继与缓存 | Local Chromium, the Worker forwarding function and the built service worker fetched four core entry files once across two visits. Synthetic faults covered registration loss, direct tunnel failure, DNS, a different PC, log rotation and delayed process exit. 隔离 Chromium 二次打开未重复传输四个入口文件，模拟外网故障与延迟退出 |
| History and images / 长会话与图片 | Three 50-turn pages from 500 synthetic turns used one native read. A stale cursor and a later page failure recovered to 64/64 gallery entries in Chromium. 500 轮模拟历史连续翻三页只读一次，图库在游标和网络故障后恢复 64 个条目 |
| Android client / 安卓 | Public APK versionCode 8, min API 26, target 35, same project certificate. JVM checks covered WPF QR decoding, previous links, offline waiting, bounded retries, renewal throttling and image storage. 原签名 APK，二维码、旧链接、离线等待、重试上限、续期与图片缓存已做 JVM 检查 |
| Mobile interface / 移动界面 | Isolated Chromium at 320/360/390/430 CSS pixels, light and dark screens, alert deduplication, draft guard, code and diff wrapping. 17 WebKit checks with local fixtures, including healthy resume, interrupted requests and zero write replays. 模拟窄屏、提醒、草稿、代码折行和恢复，无自动重发 |

**Open hardware checks** — A physical Android upgrade, camera pairing, real sends and approvals, mobile network switching, live Cloudflare redeployment and rotation, and Windows sign-in remain untested. The Windows EXE lacks an Authenticode signature. Alerts run in the foreground.

**待实机验证**　Android 覆盖安装、相机扫码、真实发送和审批、移动数据切换、真实 Cloudflare 重新部署与隧道轮换、Windows 重新登录。Windows 安装程序未做 Authenticode 签名。应用仅提供前台提醒。

## v0.2.0 prerelease / 预发行版

[Release](https://github.com/SunS1eep1ng/codex-phone/releases/tag/v0.2.0) · [Windows and Android CI](https://github.com/SunS1eep1ng/codex-phone/actions/runs/50753248084) · `5067656`

All three public downloads matched the local SHA-256 digests. The downloaded installer passed `--self-test` and the APK signature was verified. 从 GitHub 公开下载三份附件，哈希与本地构建一致。下载的安装程序通过隔离自检，APK 签名校验通过。

| Environment / 环境 | Verified in this build / 本版实测 |
| --- | --- |
| Windows 11 x64 | Installer self-test under a temporary Unicode path with only system tools and PowerShell on PATH. Install, upgrade, injected activation failure, previous phone session renewal, shortcut targets and cleanup. 隔离目录安装升级、故障回退、旧手机凭证续期、菜单和登录启动入口及清理 |
| Desktop 26.1215.5372.0 | Opt-in native list and same-thread history read. 官方应用只读检查通过 |
| Windows UI | 50 WPF assertions with simulated status, account selection, provider forms and revocation. Android JVM decoder read the WPF-rendered QR. 模拟状态面板与二维码跨端解码 |
| Gateway and Agent | 127 Node tests. Packaged runtime exercised local pairing, renewal, UI load, thread read via a simulated Desktop and revocation. 模拟桌面，使用安装后的真实网关与上游界面 |
| Cloudflare | Generated config and KV binding dry run, isolated workerd, simulated account selection, interrupted publish and retry. 离线构建、隔离运行、模拟授权与失败重试 |
| Android | API 26 minimum, target 35. Signed public APK versionCode 7 matches the v0.1.4 signer. JVM tests cover link parsing, thread restore, QR and image storage. 新旧公开包签名一致，未在手机覆盖安装 |
| Mobile UI | Chromium at 320/360/390/430 CSS pixels, 16 WebKit loopback recovery checks. Three compact pages for 127 synthetic turns used one Desktop read. A separate simulated second-page failure recovered to 62/62 thumbnails. 模拟窄屏、断线与长历史，第二页中断后自动加载全部 62 张测试缩略图，未测手机实际耗时 |

**Still open** — Fresh physical PC timing, a new live Cloudflare account flow, actual Windows sign-in, camera pairing, phone send/approval, mobile data and live tunnel rotation. The Windows executable has no Authenticode signature. Verify SHA256SUMS before running.

**待实机验收** — 全新电脑首连耗时、真实 Cloudflare 授权发布、Windows 实际重新登录、手机相机扫码、发消息、审批、切换移动数据和真实隧道轮换。Windows 安装包没有 Authenticode 签名，运行前请核对 SHA256SUMS。

## Previous versions / 旧版本

**0.1.3 preview.** Verified the Activity UI with synthetic threads at 320, 360, 390 and 430 CSS pixels, including dark mode, filtering, pagination, draft protection and same-device navigation. The Android WebView commands were tested in isolated Chromium with the legacy and compact gateway responses. A physical phone test is still required.

**0.1.3 预览版。** 活动视图在 320、360、390 和 430 像素宽度下通过模拟会话测试，覆盖暗色模式、筛选、分页、草稿保护和同设备跳转。在隔离 Chromium 中验证了旧网关和精简接口两种模式。真机操作仍待验收。

**0.1.2 preview · 2026-12-20.** Windows 11 x64 panel launch and single-instance activation tested. Isolated WPF checks cover status, service actions and pairing with synthetic data. Desktop 26.1215.5372.0 passed native list and same-thread history reads. Android signing and public package upgrade metadata were checked. Physical phone installation, streaming and live approval responses still require acceptance.

**0.1.2 预览版 · 2026-12-20。** Windows 11 x64 已实测面板启动和重复打开。服务开关、状态和配对在隔离环境中验证。桌面版 26.1215.5372.0 已实测原生会话列表与同一会话的历史读取。安卓端已检查签名和覆盖升级条件，真机安装、流式回复和实际审批仍待验收。

Mobile UI, 0.1.1 candidate (2026-12-20) · Isolated Chromium tests used the built interface with synthetic conversations at 320, 360, 390 and 430 CSS pixels. The host JVM decoded a rendered pairing QR using the Android decoder. Camera permissions, lens focus, actual Android WebView and live phone pairing still need hardware acceptance.

手机界面 0.1.1 候选版（2026-12-20）· 在隔离的 Chromium 中用模拟会话验证了 320、360、390、430 像素宽的构建界面。电脑 JVM 使用安卓端解码器读取了渲染后的配对二维码。相机权限、实机对焦、系统 WebView 和新版真机配对仍待验收。

The unreleased 0.1.1 source passes isolated fault-injection and browser recovery tests. Its new Desktop-owned manager-service adapter was also checked against Desktop 26.1027.3384.0 using native thread/list, same-thread read, and pending-approval snapshot reads. Sending messages and responding to live approvals remain separate phone acceptance checks.

0.1.1 源码已做隔离故障注入与浏览器恢复验证，并通过桌面版 26.1027.3384.0 的新会话服务实机只读检查：原生会话列表、同一会话读取、待审批快照。手机发送消息和实际审批分别验收；发行 APK 版本见 Releases。

| Component / check                                | Status / 状态                                   | Evidence / 范围                                                                                             |
| ------------------------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Windows 11 x64 + Node 24.16.0                    | Tested / 已实测                                 | Build, isolated gateway/Agent tests, native read-only check                                                 |
| Official Desktop 26.1023.6123.0                  | 0.1.0 read-only tested / 旧版只读已实测         | 0.1.1 remains isolated-only; do not infer live acceptance                                                   |
| Official Desktop 26.1027.3384.0                  | 0.1.1 native read-only tested / 原生只读已实测  | Desktop-owned service discovery, thread/list, same-thread read and pending approvals; no new manager or CLI |
| Official Desktop 26.1215.5372.0                  | 0.1.2 native read-only tested / 原生只读已实测  | Loaded service registry, recent conversation snapshot, thread/list and same-thread history read             |
| Other Desktop versions                           | Not tested / 尚未实测                           | Capability probe required; no compatibility claim                                                           |
| Upstream v0.1.101                                | Tested / 已实测                                 | Verified archive hashes, bundled library/static UI, isolated full Agent integration                         |
| Native send/resume + approval adapter            | Simulated / 模拟已验证                          | Same thread ID, resume-before-send, approval notification/reply mapping                                     |
| Public APK API 26 / target 35                    | 0.1.2 build/signing verified / 构建签名已验证   | aapt2/javac/d8/zipalign/apksigner, matching public signing certificate and increased versionCode             |
| Recovery/rollback/control/stream lifecycle       | Isolated tested / 隔离已验证                    | No native/phone/real cloud actions; details in CHANGELOG and test files                                     |
| New public APK on Huawei Mate 70 HarmonyOS 4.x   | Not tested / 尚未实测                           | Earlier personal prototype worked; that is not acceptance of this APK                                       |
| Cloudflare template                              | Isolated workerd tested / 隔离运行时已验证      | KV registration, authenticated WSS upgrade forwarding; no live account involved                             |
| New managed provider on a real account           | Not tested / 尚未实测                           | Per-user deployment/phone reachability required                                                             |
| Provided HTTPS                                   | Contract + isolated auth tests / 接口与隔离验证 | Live server/domain acceptance depends on user deployment                                                    |
| Other Windows versions, macOS/Linux desktop, iOS | Not supported/tested / 不支持或未实测           | Outside v1 scope                                                                                            |

## Required acceptance for an installation / 每套安装的验收

- [ ] `doctor --json`: native thread/list, relay identity, anonymous HTTP and WSS rejected.
- [ ] Existing native thread continued on phone; same ID/reply visible on Desktop.
- [ ] APK closed/reopened without password; last conversation restored.
- [ ] Innocuous permission request approved on phone and reflected on Desktop.
- [ ] Mobile-data access to the user's fixed endpoint.
- [ ] Own test tunnel rotated; fixed origin and saved authorization recover.
- [ ] Dedicated Start-menu entry launches/reuses the correct official instance, including after Store update.
- [ ] Own phone authorization revoked; old HTTP/WSS rejected and active WS closed.

Default `npm test` uses temporary config and mocks. `npm run test:native -- --allow-desktop-read` is an explicit read-only desktop check, never a restart. Live phone/tunnel checks require the user's participation and are never silently run against another installation. Failed internal capability checks require a maintained compatibility fix, not arbitrary agent source edits.

默认测试只用临时状态与模拟服务，原生测试需显式选择且不重启应用。手机／中转实测需用户配合，不能对其他安装悄悄操作。内部接口不兼容由项目维护修复，不能交给每位用户的 agent 临时改核心源码。
