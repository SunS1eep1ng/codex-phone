# 排错指南

| 现象 | 下一步 |
| --- | --- |
| 授权页关闭或短码过期 | 重新点「授权 Cloudflare」，按新短码确认。已授权时可读回账号。发布失败后用同一账号重试，已记录的 KV 会复用 |
| 提示没有 workers.dev 子域名 | 到 Cloudflare 的 Workers & Pages 设置里开通免费子域名，再回面板重试 |
| 桌面能读会话，外网还未连通 | 新隧道地址传播可能需要约一分钟。再用移动数据测试入口。修改代理时先暂停服务，打开「连接设置」。自有 HTTPS 还要核对网关端口和 WebSocket 转发 |
| 浏览器能打开，APK 连不上 | 若使用按应用分流的 VPN，把当前安装的远程vibe 加入列表。先点「仅检测连接」保留配对码 |
| 锁屏后没有提醒 | 使用 v0.3.2 及以上 APK 和 v0.3.1 及以上电脑端，确认电脑面板显示「可以连接了」。在「••• → 待办通知」点「测试通知」检查系统权限。测试只验证手机显示。检查「提问和审批」通知类别、锁屏权限和后台运行限制。华为手机允许后台活动，按应用分流时应包含远程vibe。强行停止或重启手机后请重新打开应用 |
| 电脑有问题，手机没有题卡 | 确认 Windows 网关和 APK 都是 v0.3.1 或更新版。打开「活动 → 待办」点刷新。题卡需要桌面提供结构化请求，普通文字提问直接在聊天框回答。旧版桌面可能只支持同步问题 |
| 刷新后才看到待办 | 检查中继是否转发 `/phone-api/live?deviceId=…` 的 WebSocket 升级、Cookie 和查询串。切回前台会重新连接并读回待办 |
| 提交后提示未收到确认 | 打开原会话检查回答或审批是否已经生效。仅在仍需处理时点「我已核对，重新允许提交」并再次提交。草稿保留在当前网页内，刷新整页或关掉应用会清除草稿 |
| 升级后界面仍反复下载 | 两端都更新。旧版 Worker 需要[用原账号重新发布](relay.md#cloudflare)才允许缓存脚本和样式 |
| `desktop_not_registered` | 固定入口还没有收到电脑地址。保持服务开启，等待 KV 更新，再检查隧道是否注册成功 |
| `desktop_unreachable` | 检查本机网关和隧道。托管的 Cloudflare 通道会检查持续故障，保留手机原配对 |
| `invalid_gateway` | 检查 HTTPS 入口的 `/phone-api/info` 能否返回设备信息，排除其他登录页或重定向 |
| 登录 Windows 后服务仍暂停 | 手动暂停会保留，点「开启服务」恢复 |
| Codex 卡在登录页或项目列表为空 | 为避免选错同名入口，按 **Win+R**，运行 `shell:AppsFolder\OpenAI.Codex_2p2nqsd0c76g0!App`，核对原账号和项目。这样直接打开可能没有手机接口。要连接手机，请使用支持开始菜单注册入口的远程vibe 版本。原版 v0.3.1 Windows 安装包尚未包含此修复 |

使用独立安装包可按[部署指南](agent-setup.zh-CN.md)调用内置运行环境诊断。下文的仓库命令供源码用户使用。

打开「远程vibe」，点击「重新检查」。如果外网中继已连通但 Codex 桌面会话尚未连接，先按面板提示处理桌面端。手机授权数表示有效授权记录。点 × 收进托盘，暂停服务才会断开远程访问。卸载时报 `panel_still_running` 时，请在托盘右键选择「退出面板」。

先运行 `node scripts/manage.mjs status --json`，再运行 `doctor --json`。service.log 只在本地查看，不要公开原始日志、配对页、配置、凭证、项目路径或会话内容。

升级后使用固定的 `scripts/Manage.ps1`／`scripts/manage.mjs` 入口：保留的旧 `dist/cli.mjs` 是回退副本，不一定是当前代。候选准备失败不影响旧服务；激活失败必须检查是否真的回退成功。`installation_rollback_failed` 表示需要诊断，不能说已经恢复。

恢复提示不会重发 prompt。结果不确定时先核对原生会话，确认后才点击“已核对电脑记录”；是否另发新请求由用户决定。草稿和附件会延迟刷新。守护进程不能让休眠／离线电脑可达，也不能修复不兼容的桌面内部接口。

| 症状／代码 | 含义与处理 |
|---|---|
| `service_not_running`／`service_start_failed` | 运行 start，检查私有 service.log、Node 版本、构建是否完成、目录权限及保存的端口。 |
| `desktop_normal_exit_required` | 当前 Codex 未开启本机回环接口（CDP）。保持服务运行，等方便时正常退出一次 Codex，包括托盘。服务会带上接口参数重新打开它。只要这个实例仍在运行，就能单独暂停、恢复服务。 |
| `desktop_activation_unavailable` | Windows 找不到官方应用的开始菜单注册入口。检查当前 Windows 用户的 Microsoft Store 安装状态。 |
| `desktop_activation_failed` | Windows 未能激活已注册的应用。先验证上面的 **Win+R** 入口，再通过远程vibe 重试。若仍失败，记录桌面版本和错误码。 |
| `desktop_profile_mismatch` | `chatgpt-desktop.exe` 别名可能打开另一份用户配置。先只正常关闭确认由别名启动的空白窗口。不要退出原账号，也不要复制登录文件。 |
| `desktop_not_installed` | 安装并登录官方 Windows 应用，不要用 CLI 替代。 |
| `desktop_port_owner_invalid` | 端口不属于官方回环实例；不能结束它，检查真实运行版本与配置。 |
| `UNSUPPORTED_DESKTOP_*`／manager 或历史错误 | 内部接口改变或没有兼容的本地 manager。提供版本和脱敏错误，由项目维护兼容性，不临时修改官方程序。 |
| 握手通过但 doctor 失败 | Agent 连接或握手不够，继续检查原生 thread/list、登录与完整历史。 |
| `relay_not_configured` | 配置自有 HTTPS 入口或部署 Cloudflare。 |
| `relay_unavailable` | 分别检查入口身份、TLS／DNS、隧道日志、Worker 注册与匿名 HTTP／WSS 拒绝。 |
| `authentication_boundary_failed` | 反向代理指向了认证网关以外的服务，修正路由，不绕过检查。 |
| `service_already_starting` | 另一进程持有服务租约，等待并看 status。不要删活跃租约；已退出 PID 的租约会在下次启动恢复。 |
| `pairing_expired`／`pairing_locked` | 重新运行 pair。码有效 10 分钟，错误 20 次后该码锁定。 |
| `wrong_computer` | 入口身份与配对／已存电脑身份不一致，修正入口，不忽略身份校验。 |
| `phone_not_authorized` | 凭证过期或被撤销，或临时会话无效。应用用 Keystore 凭证续期；长期授权失效才重新配对。 |
| 老会话没有历史 | 显式运行原生历史只读验收，不能只依赖渲染器缓存。 |
| 仅 Wi-Fi 能用 | 用移动数据测试固定 HTTPS 入口，不只检查电脑回环服务。 |
| 浏览器能打开，应用却报连接关闭 | 在确认页点「仅检测连接」。使用 VPN 分流时，将当前安装的「远程vibe」加入代理应用列表，再重试。不同包名需分别设置。 |
| 相机未授权或扫码失败 | 扫配对二维码，跳过安装包二维码。也可粘贴链接或输入 HTTPS 地址和 8 位码，摄像头权限可选。 |
| Worker health 能开但界面不行 | health 只证明 Worker 可达，还需检查电脑注册、phone-api/info、doctor 和手机授权。 |
| Store 更新后多版本并存 | 验证旧进程仍属官方后复用，下一次正常退出时再打开新版本。 |
| 旧 Android 的网页错误 | 更新系统 WebView。无需 Google 服务，但需要现代网页引擎。 |

Cloudflare 恢复：后台会重启自己创建的 cloudflared 子进程，并向固定 Worker 注册新地址。KV 更新可能约一分钟才传播。Worker 不能唤醒离线／休眠电脑；电脑应保持唤醒，接入层持续运行。专用 Codex Phone 入口会另启独立接入层守护，CLI 可用 start --supervise 选择启用；主动 stop／uninstall 会写入停止标记并等待守护退出，避免服务被重新拉起。首版仍不安装 Windows 登录自启动。

账号授权：本地 OAuth 回调监听器消失时重新登录；缺少 `workers_scripts:write` 是 Cloudflare 发布授权问题，不能归因于桌面连接。不要把 token 粘贴进脚本或公开报告。先检查免费额度与服务可用性，不能承诺任意规模永久免费。

Windows 已知经验：空日志合法；读活动日志必须允许共享；子进程退出码要保留；重复启动必须通过认证管理接口复用。不要恢复原型的全局 HTTP 钩子、打包字符串补丁、上游默认 Tauri Agent 配置或私人代理端口。

提交 issue 请提供操作系统、Node／桌面版本、中转类型、错误码与失败验收步骤，移除地址、ID、用户名和会话内容。[安全报告](../SECURITY.md)也不能含有效凭证。
