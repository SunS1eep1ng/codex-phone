# v0.3.1 手机端接收优化说明

本次优化针对手机端打开会话、活动列表和图片历史时的重复读取与等待问题。所有改动都保留现有认证边界和旧客户端的回退路径。

## 1. 线程增量读取与前端透明接管

### 方案

- 网关新增 `POST /phone-api/thread-diff`。客户端提交已缓存的线程窗口，网关读取规范线程后按 `threadTurnStartIndex` 和最近十轮窗口计算差量。
- `src/diff.js` 在手机页面注入的 `window.fetch` 上拦截 `thread/read` 和 `thread/resume`。首次请求使用原始 RPC 并在内存中保存窗口，后续请求优先使用差量接口，再合并为原有响应结构。
- 窗口不连续、接口返回 404 或其他非成功状态、响应解析失败、超时、取消信号以及旧网关都回退到原始 RPC。一次会话确认旧网关不支持差量接口后会暂时降级，避免每次请求重复探测。
- 网关在原生读取前后复核授权，参数错误返回 400，撤销竞态返回 401 且不启动原生读取。

### 如何验证

运行 `node --test tests/thread-diff.test.mjs tests/activity-feed.test.mjs`，检查窗口对齐、合并结果、回退行为和授权竞态。运行 `npm run build`，确认注入脚本进入手机恢复脚本和 Android 页面脚本。

### 风险

差量依赖客户端持有连续窗口。窗口被丢弃或上游响应结构变化时会增加一次完整 RPC，但不会改变会话数据。差量只保存在当前页面内存，不写入持久化存储。

## 2. JSON 响应 gzip

### 方案

- 网关为带有 `Accept-Encoding: gzip` 的大于 1 KiB 的 JSON 响应启用 gzip，并设置 `Content-Encoding`、`Vary`，移除旧的 `Content-Length`。
- `writeHead` 的状态码和 headers 会先被记录。`text/event-stream` 以及非成功状态会立即走原始写出路径，避免 SSE 等待完整响应体。
- WebSocket 的 permessage-deflate 没有在网关层强行开启。现有 WebSocket 协议和上游协商保持不变，避免改变 Desktop 兼容性。

### 如何验证

运行完整 `npm test`，其中生命周期测试确认事件流能立即收到响应头。对带 gzip 协商的大 JSON RPC 检查 `Content-Encoding: gzip` 和 `Vary: Accept-Encoding`，对事件流检查不被缓冲。运行 `npm run build` 检查构建产物。

### 风险

压缩会消耗少量 CPU 和临时内存。小响应、SSE、已有内容编码和非成功响应不压缩，客户端不支持 gzip 时保持原响应。

## 3. 共享线程读取缓存与历史索引

### 方案

- `createThreadReadCache` 提供短 TTL、同线程 single-flight 和显式失效，供线程读取、历史分页、图片图库和恢复路径复用。
- history-pages 只在 turn 结构变化、连接重置、撤销或 TTL 到期时失效。turn ID 集合让分页游标命中使用常数时间，同时保留快照大小和数量上限。
- thread-live-state 只返回最近十轮，和上游线程窗口保持一致。
- thread-images 复用共享读取结果。图库扫描保存受控大小的 turn ID 索引，后续游标查询为常数时间，图片路径仍经过授权、文件类型和文件身份校验。

### 如何验证

运行 `node --test tests/history-pages.test.mjs tests/thread-images.test.mjs tests/gateway-lifecycle.test.mjs`，检查 single-flight、TTL、结构性失效、游标命中、撤销清理和图片授权。运行完整 `npm test` 检查与现有 RPC、事件流行为的兼容性。

### 风险

缓存是进程内短期状态，重启后自然清空。上游返回异常或 turn ID 缺失时会放弃快照并重新读取。实时状态裁剪减少传输量，调用方需要继续依靠原有分页接口取得更早内容。

## 4. 活动列表 ETag 与 304

### 方案

- `/phone-api/activity` 根据活动 JSON 生成 ETag，并在 `If-None-Match` 命中时返回 304，不重复发送未变化的列表。
- `src/activity.js` 在内存中按路径保存 ETag，下一次请求带上条件头。304 被视为未变化并沿用当前 UI 状态，响应缺少 headers 时仍能兼容旧测试桩和旧网关。

### 如何验证

运行 `node --test tests/activity-feed.test.mjs tests/activity-ui.test.mjs`，检查 ETag、304、本地状态复用、轮询失败回退和设备切换。再运行 `npm test`、`npm run build` 与 `npm run audit:publish`。

### 风险

ETag 只用于当前页面内存，刷新页面后会重新获取一次数据。授权检查仍在活动读取前后保留，304 不会绕过身份验证。

## 结论

四项优化已在网关、注入脚本和 Android 构建入口中接通，并由定向测试和完整测试覆盖。旧客户端仍可走原始 RPC，无法使用差量或 gzip 时自动回退。发布前应保持构建、完整测试和发布审计均通过。

## 第二轮：全量审查优化

### 1. 读缓存失效边界和容量

- `src/thread-read-cache.mjs` 为每个线程保存读取代次。失效后，尚未完成的旧读取只能返回给原调用方，不能重新填入缓存。
- 缓存默认最多保留 32 个线程，并在失效代次长期增加时清理无用记录。命中时更新顺序，避免固定访问模式挤掉最近使用项。
- 验证方式是 `tests/history-pages.test.mjs` 中的并发失效和容量测试。
- 风险是容量上限会让很少访问的线程再次读取 Desktop，换来稳定的进程内存占用。

### 2. 历史和图片分页游标索引

- `src/history-pages.mjs` 和 `src/thread-images.mjs` 为已保存快照建立 turn ID 到下标的 Map。
- `src/gateway.mjs` 优先使用索引，快照不存在时仍保留原来的线性扫描回退，旧客户端协议不变。
- 验证方式是历史页和图库测试中的游标命中测试，测试会让线性扫描路径抛错以确认索引生效。
- 风险是每个短期快照多占少量 Map 内存，快照 TTL、数量和图片索引大小上限仍然有效。

### 3. 坏 JSON 请求的固定错误

- `src/gateway.mjs:bodyJSON` 将 JSON 解析失败统一转换为 400 和 `invalid_json`，请求过大仍保留 413。
- `tests/auth-gateway.test.mjs` 增加坏请求体回归测试。
- 这样手机端可以区分请求格式错误和 Desktop 或网络故障，也不会把解析器内部文案暴露给客户端。

### 4. 已编码响应的压缩保护

- `src/gateway.mjs:installJsonCompression` 同时读取响应对象和 `writeHead` 参数中的 `content-encoding`，已有编码的响应直接透传。
- `tests/gateway-lifecycle.test.mjs` 使用有效 Brotli 响应确认不会重复 gzip，事件流测试继续确认首包及时发送。
- 风险是仍然只对成功的 JSON 响应做 gzip，SSE、图片、非成功状态和已有编码保持原路径。

### 本轮验证

- 定向测试覆盖 21 个用例，全部通过。
- 完整验证结果为 `npm test` 197/197 通过，`npm run build` 成功，`npm run audit:publish` 成功，公开清单 157 项通过审计。

## 第三轮增量读取

### 1. Y1 切换电脑时按设备隔离会话

**问题与证据**　原来的 `src/diff.js:deviceId` 优先读本地存储。测试中地址栏已切到第二台电脑，增量请求仍带第一台的 ID。`src/gateway.mjs` 的 `/phone-api/thread-diff` 对设备不匹配返回 400。另一个问题是缓存只用会话 ID 作键，旧设备的响应晚到时能覆盖新设备的同名会话。

**改动**　`rpcRequest` 在异步读取请求体前记下地址栏中的设备。旧路由没有设备段时才读本地存储。完整读取和增量读取都使用设备 ID 与会话 ID 组成的键。显式设备段非法、请求指定的设备与路由冲突或增量响应标识不匹配时，保留原始 RPC 路径。

**验证与风险**　`tests/thread-diff.test.mjs` 覆盖路由解码、旧路由、存储不可用、设备切换时旧响应晚到，以及响应设备不匹配。新设备首次打开同名会话需要完整读取一次。整个页面仍最多保留 8 个窗口，不持久化会话内容。

### 2. Y2 只给有变动的轮次重新计算摘要

**问题与证据**　原来的 `src/diff.js` 在每次合并后都把所有轮次重新序列化并计算 SHA-256。测试用真实 Web Crypto 统计调用次数，首次读十轮后再读一次完全相同的内容，旧代码的累计次数从 10 增到 20。

**改动**　`merge` 根据网关返回的 `windowTurnIds` 还原顺序。未变轮次沿用缓存里的内容和摘要，`changedTurns` 中的每一轮都由 `cacheTurn` 重新计算，包括 ID 没变但内容更新的轮次。窗口缺项或无法合并时仍回退到完整读取。网关确认不支持增量读取后，后续完整读取也跳过摘要计算。

**验证与风险**　同一个十轮窗口再次读取时，额外摘要计算从 10 次降到 0 次。修改一轮、再滑入一轮，各增加 1 次。测试还逐项比对滑动后的摘要、起始下标和正文。正在生成的末轮即使内容暂时相同，只要网关将其列为变更就会重算。这里统计的是调用次数，未测真机耗时或耗电。

### 复验方式

- 运行 `node --test tests/thread-diff.test.mjs tests/activity-ui.test.mjs tests/activity-feed.test.mjs`，本轮 21/21 通过。
- 在仓库内的独立源码副本中运行 `npm run build` 和 `npm test`。构建成功，页面引用的恢复脚本版本与文件内容一致。基线 197/197 通过，修改后在 Node 24.20.0 和 22.23.2 上均为 201/201 通过。原工作区 `dist/upstream/` 的 29 个文件内容和修改时间均未变。
- 运行 `node scripts/android-build.mjs`，本轮 JVM 检查和未签名 APK 构建通过。解包核对 `assets/mobile.js` 包含本次 `src/diff.js`，未做手机安装或真实连接验收。
- 在原工作区运行 `npm run audit:publish`，公开清单 157 项全部通过。本轮沿用现有公开文件，无需扩充清单。

## 后续补充：安卓端修复与汉化收尾（2026-12-28）

- 手机端选图：`MainActivity.java` 改用 `ACTION_OPEN_DOCUMENT`，兼容 `data`/`ClipData`/`EXTRA_STREAM` 解析结果，复制到 `cache/picked/` 后经新增的 `PickedFileProvider` 交给 WebView；拿不到文件时弹框显示系统原始返回值。配合网关 `upload-file` 白名单与 `showFileFeedback` 上传失败提示，已真机验证。
- 安卓「远程 vibe」本地文件链接：`shouldOverrideUrlLoading` 拦截同源 `/codex-local-browse`、`/codex-local-edit`、`/codex-local-file` 整页跳转并 Toast 提示，避免打开上游 `File not found.` 裸 JSON；`onBackPressed` 在页面脚本无法处理时优先 `leavePage`（有历史 `goBack`），不再直接退后台。
- 手机端汉化：`mobile.js` 在中文界面下原地翻译动态文本节点及 `title`/`aria-label`（Automations、Browse files、Export Project、Copy path、Pin/Unpin thread 等），英文界面不变。
- 测试：新增 `tests/mobile-translation.test.mjs`、`tests/android-navigation.test.mjs`；全量 `npm test` 209/209 通过，构建与发布审计通过。
