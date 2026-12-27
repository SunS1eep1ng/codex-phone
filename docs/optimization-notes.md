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
