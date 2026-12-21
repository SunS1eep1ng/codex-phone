# Changelog

## 0.2.0 — Install, pair and reconnect / 安装、配对与重连

- Standalone Windows x64 Setup bundles Node, Wrangler, cloudflared and the panel. Choose Cloudflare or your own HTTPS gateway, enable tray startup and revoke phones in the UI. Updates preserve grants and attempt rollback on failure.
- Android restores the last valid conversation, probes after short app switches and resumes compact image scans. The gallery defers disruptive page reloads while open.
- Windows 新增独立安装包、可视化中继授权与发布、代理、登录启动和单台手机撤销。升级保留原授权，激活失败时尝试回退。
- Android 重开回到最后一条有效会话，短暂切后台先检查连接，图库分批获取图片索引，断线恢复时保留当前浏览位置。
- [Migration / 迁移](docs/migration.md) · [Tested configurations / 实测范围](docs/compatibility.md)

## 0.1.4 — Android gallery preview / 安卓会话图库预览

- Browse uploaded references and generated pictures across history pages, retry individual transfers and reuse encrypted originals after reopening the app. The Windows gateway streams verified user uploads up to 16 MiB each, including older turns.
- 安卓端新增「全部图片」，支持跨页查看、分批加载、单图重试和本机加密缓存。Windows 网关按完整会话核对用户上传的参考图，单张支持至 16 MiB。

- Load saved PNGs separately from conversation history when Desktop supplies large inline image results. Match the thread, generation ID and decoded size before using the existing authenticated image route.
- 修复大量生成图导致手机加载会话时出现 `Max payload size exceeded` 的问题。匹配到本机原图时，先返回消息和图片链接，滚动到图片附近时再加载原图。

## 0.1.3 — Mobile Activity / 手机活动视图

- Open Activity from the composer or drawer. Filter and search recent threads, follow pending approvals or replies and return to a conversation with its device context intact.
- The signed Android app can add Activity to older gateways. Updated gateways serve compact summaries and pending markers in one authenticated request. The browser joins overlapping foreground checks and skips a duplicate probe on fresh page load.
- 手机底栏的技能选择换成活动入口。按项目和会话标题搜索，查看待处理、进行中和最近更新的会话。旧网关可以搭配新版 APK，新网关增加精简活动接口。Android 返回键先退出活动视图，并在离开草稿时提示。

## 0.1.2 — 远程vibe / RemoteVibe preview

- Run the Windows panel from Start, check Desktop and relay health, pause access, or pair from a short-lived QR code. The tray icon shows connection status, and a second launch restores the existing panel.
- Android and Windows share the 远程vibe name and icon. The Android app keeps the same public package ID and pairing format.
- Support the Desktop 26.1215 service registry and incremental recent-conversation updates while preserving the previous service and manager paths.
- Windows 端增加开始菜单入口、托盘状态、连接检查、服务开关和扫码配对。安卓端沿用公开包名，保留原配对协议。适配桌面端新版会话服务及最近会话的增量更新。

## 0.1.1 — local recovery candidate / 本地恢复修复候选

- Scan the locally generated QR in Android, confirm the HTTPS gateway and open native threads. Optional reachability checks preserve the pairing code. Older manual codes and pairing links remain supported.
- Add a narrow-screen conversation layout, copyable code blocks, per-app VPN guidance, network-triggered recovery and draft protection for uploaded attachment previews.
- 安卓端支持扫码配对、入口检测、应用分流提示和网络恢复重试。手机界面增加会话侧栏、独立横滑的代码与表格、代码复制和附件草稿保护。

- Preserve shared native connections after ordinary RPC rejections; fence old renderer generations and cancel in-progress connections on stop.
- Support the Desktop-owned manager service used by Desktop 26.1027, retaining the existing native session and forwarding its RPC, notifications and approvals. Discover loaded modules through CDP instead of assuming an entry-script import layout.
- Bound Agent queue/response memory, serialize chunks with send callbacks, and expose authenticated reconnect/resync state. Unknown write outcomes are never automatically replayed.
- Persist minimal write-operation metadata before dispatch; mark interrupted/unknown outcomes for conversation reconciliation without saving prompts.
- Recover phone views from authoritative native history/approvals after foreground/network/stream or native-epoch changes. Preserve unsent drafts/attachments and the selected conversation.
- Fence stale Android pairing, renewal and WebView callbacks so they cannot replace a newer connection or pairing screen.
- Close active HTTP event streams and WebSockets after revocation/expiry. Reject malformed Upgrade requests without terminating the service.
- Authenticate local control requests and responses with nonce-bound HMAC; never send the raw administrator secret to a potentially reused port.
- Use a single abortable tunnel recovery monitor. Add an opt-in external companion supervisor; explicit stop/uninstall inhibits restart.
- Retire a live Quick Tunnel rejected with `Unauthorized: Tunnel not found`, clear its stale registration and create a fresh tunnel with bounded backoff.
- Prepare candidate dependencies/build/tests before switching installations; roll back failed activation and preserve the previous code, phone state and credentials. Stable management/Start-menu entries follow the verified active generation.
- Canonicalize private paths, serialize first setup, retry bounded Windows sharing conflicts, and make parser errors honor JSON mode.
- Replace the upstream service worker as readable project code; never cache auth/business HTML or error JSON. Compose the recovery script into HTML at build time without modifying upstream compiled JavaScript.
- Prevent bundled CLI help/status from invoking the build-time upstream preparer.

修复普通错误误断连接、停止／重连竞态、发送背压、流式授权撤销、端口身份验证、升级回退、路径／并发初始化及 CLI JSON 契约。手机恢复只读取权威历史与审批，保护草稿，不重发结果不确定的操作。iOS 和新的中转架构本次不实现。

This candidate is verified with isolated tests; true Desktop/phone/relay acceptance is separate. It has not been deployed over an existing personal installation merely by building it.

## 0.1.0 — 2026-11-01

Initial MIT Windows/Android prerelease, pinned upstream UI/server, native Node Agent, pairing gateway, relay providers and bilingual deployment guides.
