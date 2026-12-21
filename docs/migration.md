# 试用、升级与回退 / Trial, upgrade and rollback

## 先辨认当前安装

| 当前情况 | 操作 | 保留什么 |
| --- | --- | --- |
| Windows 已有公开版，存在 `%LOCALAPPDATA%\codex-phone\install\active.json` | 从托盘退出面板，双击新包选择「更新或修复」 | 原电脑身份、外网地址和手机授权。旧版本目录用于激活失败时回退 |
| Windows 使用早期独立原型 | 保持原服务不动，单独安装公开版并为它新建入口 | 两边使用同一台已登录的 Codex，分别管理手机授权、服务进程和中继 |
| Android 使用公开包 `io.github.suns1eep1ng.codexphone` | 核对签名后覆盖安装。需要并行试用时先使用独立的 `.dev` 包 | 覆盖安装正常会保留手机数据。重新绑定到别的入口会替换当前配对 |
| 更换电脑 | 单独迁移官方会话和项目文件，然后重新安装、发布中继并配对 | 新设备有独立身份。不要把旧电脑的活动目录或令牌复制过去 |

## 旧原型并行演练

1. **先查现状**。确认旧手机仍能打开同一条桌面会话，记下两个入口各自的名称。原型可能使用自定义启动器、预填地址或独立配对协议。新版使用独立目录、动态端口、本机 Node Agent 和通用 APK。两者都从电脑的原生会话读取历史。不要复用原型的 Worker 名称、KV、隧道或授权记录。
2. **建立独立入口**。保留原型运行，启动公开版。若提示现有桌面实例不兼容，先停在这里，待合适时机再正常退出 Codex。面板分别验证桌面和外网，再扫码。需要保留原手机配对时，使用另一部手机或[独立测试包构建方式](../android/README.md)。
3. **核对同一条会话**。用测试会话交替从两端发送一句话，确认历史连续。分别测试短暂切后台、重开、移动网络、一个无副作用的审批和一条有旧图的会话。确认新入口稳定后再决定是否暂停旧服务。
4. **回退**。若试用不顺，暂停新服务、取消其登录启动，回到原手机应用和原入口。若已在同一 APK 内替换配对，需要在旧入口重新配对。不要通过卸载 APK 降级，卸载会清空本机数据。公开版更新若激活失败，先检查回退结果和面板状态，查看 `install\logs`。回退未确认时保留两个版本目录。

## English

**Identify the installation.** A managed public installation has `%LOCALAPPDATA%\codex-phone\install\active.json`. Exit its tray panel, open Setup and choose **更新或修复**. Updates retain device identity, relay configuration and phone grants. Activation failure triggers a rollback attempt. Inspect the result and `install\logs` before removing anything.

**Trial alongside a prototype.** Confirm that the old route works first. Keep its launcher, state, Worker, KV and tunnel intact. The public edition uses separate state, dynamically allocated ports, a local Node Agent and a generic APK. Create a new relay under a different name. Reuse the signed-in Desktop instance if compatible. If it needs to exit, wait until it is safe to do so normally. Use another phone or the [separate dev package](../android/README.md) to keep your existing phone pairing.

**Decide after verification.** Continue one test thread from both sides. Check a background switch, cold reopen, mobile data, a harmless approval and an older image. To revert, pause the new service, turn off login startup and return to the old app. Replacing the pairing in the same APK requires a fresh code to return. Uninstalling an APK deletes local data. On a replacement PC, move Desktop conversations and project files separately, then create a new installation and pair again.
