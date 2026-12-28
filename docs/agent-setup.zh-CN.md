# AI agent 部署指南

先读 `AGENTS.md`，再按本指南操作。使用当前用户的环境。源码安装命令在仓库根目录运行。普通配置通过面板、命令或私有配置项完成。

## v0.3.1 默认安装方式

从 v0.3.0 升级时保留原公开版的配置、配对和中继。安装后，在测试会话中等 Codex 提出结构化问题，确认「活动 → 待办」能看见。由用户从手机提交一次，核对电脑同一会话收到回答。下一题改在电脑回答，确认手机自动移除该题。如果提交状态不明，先核对原会话。不要代答用户的问题或授权。

普通用户优先从[发行页](https://github.com/SunS1eep1ng/codex-phone/releases/tag/v0.3.1)下载安装包和签名 APK，按 SHA256SUMS 核对后跟随[快速开始](../README.zh-CN.md)操作。安装包自带 Node、Wrangler、cloudflared 和面板。用户本人确认授权，按提示正常退出桌面应用并扫码。分别验证原生会话与外网访问。修复或卸载直接重新打开安装包。替换旧入口前先看[迁移指南](migration.md)。

从 v0.2.0 升级时保留状态目录，电脑和手机都覆盖安装。旧版 Cloudflare Worker 仍会禁止复用静态文件。说明[使用原账号重新发布](relay.md#cloudflare)的效果后，由用户决定是否更新云端。核对入口地址保持不变、原有手机授权可续期。

安装后可用以下 PowerShell 命令做只读诊断，无需克隆仓库或安装系统 Node。

```powershell
$state = Join-Path $env:LOCALAPPDATA 'codex-phone'
$root = (Get-Content -LiteralPath (Join-Path $state 'install\active.json') -Raw -Encoding UTF8 | ConvertFrom-Json).root
& (Join-Path $root 'runtime\node.exe') (Join-Path $root 'scripts\manage.mjs') --state $state doctor --json
```

以下步骤仅供源码安装和开发使用。

## 1. 检查现状

1. 确认 Windows x64、Node >=24.16.0、Git，以及已安装并登录的官方 Codex 桌面应用；不要读取或复制 OpenAI 登录文件。
2. 重复安装前先检查现有状态和 status。升级保留身份与授权。另建测试部署时，使用 `--state` 或 `CODEX_PHONE_STATE`，并使用独立中转资源。
3. 只询问无法自动发现的信息：是否外出访问、使用自有 HTTPS／WSS 还是 Cloudflare、是否需要进程级代理。不得假定代理端口，不要求购买域名。
4. 阅读 `docs/compatibility.md`。未实测版本不等于已支持；能力检查失败应报告兼容性问题，不能直接修改桌面应用。

## 2. 准备本地代码

```powershell
.\scripts\Install.ps1
```

安装程序准备依赖、用系统自带的 .NET Framework 编译面板、运行检查并创建 **远程vibe** 开始菜单入口。安装生成独立电脑身份、管理与 Agent 密钥，限制状态目录权限。重复执行保留身份、手机授权和自定义设置。保留仓库用于管理和升级。手机只需安装签名 APK。

## 3. 配置用户中转

Cloudflare：先准备部署，运行 `npx wrangler login`，由用户在浏览器完成授权。按当前 Wrangler 的要求申请发布脚本与 KV 等权限。若 OAuth 回调因本地监听器退出而失败，重启登录并给出新链接或短码，不反复使用过期码。

通过 `npx wrangler whoami` 获取可用账号，存在多个账号时请用户选择。不要将 OAuth token 粘贴到对话、日志或 Git。随后运行：

```powershell
node scripts/manage.mjs relay cloudflare deploy --account USER_ACCOUNT_ID --json
```

命令生成 Worker 名称、创建或复用指定 KV、发布仓库模板并设置随机注册密钥。Wrangler 配置写入私有状态目录；重试复用已保存资源。新增账号、域名或付费服务必须由用户决定，默认不购买、不升级。

自有 HTTPS：用 `setup --endpoint https://USER_ORIGIN` 设置入口，按 `docs/relay.md` 帮用户配置已有代理。仅转发私有 config.json 中的网关端口；不要公开整个配置文件、管理接口或桌面 CDP。代理改写 Host 不得授予授权。

如有需要，用 `setup --proxy http://USER_PROXY:PORT` 配置进程级代理，不改系统设置。网络出错分别检查电脑与手机；手机能打开 Worker 健康地址，并不能证明电脑也能访问。

## 4. 启动与诊断

```powershell
node scripts/manage.mjs start --supervise --json
node scripts/manage.mjs doctor --json
```

读取结构化字段，不匹配本地化报错字符串。退出码 0 表示成功、2 表示需人工操作或尚未就绪、1 表示操作失败。status 只描述后台状态，doctor 必须验证原生 `thread/list`、入口身份及匿名 HTTP／WSS 拒绝。

如果已验证官方桌面实例的本机回环接口（CDP），可以单独暂停、恢复远程vibe。即使 Store 已注册新版本，也复用这个实例。如果当前实例没开启接口，保持服务运行，等用户方便时**正常退出一次 Codex，包括托盘**。不要强制关闭应用或结束其他端口的进程。

原版 v0.3.1 Windows 安装包尚未包含此修复。更新后，Codex 退出时，服务通过 `IApplicationActivationManager` 激活开始菜单注册的 `OpenAI.Codex_2p2nqsd0c76g0!App`，并附上本机回环参数。避免直接运行包内 EXE 或使用 `chatgpt-desktop.exe` 别名。即使程序包身份相同，别名也可能打开另一份用户配置。先核对原账号和项目，再检查原生 `thread/list`。启动错误码见[排错指南](troubleshooting.zh-CN.md)。

原生模块、manager 或历史检查失败时，报告不兼容的版本和不含会话内容的错误。不能替换成 CLI 会话、独立模型 API、提取凭证或临时补丁来绕过。

## 5. 由用户完成手机验收

1. 下载本仓库 release 的签名 APK 并核验 SHA-256。通用 APK 不预设地址；API 26 只是安装下限，仍需要现代 WebView。
2. 在「远程vibe」点 **配对手机**，或运行一次 `pair --open`。生成新码会让旧码失效。二维码、链接、配对码和 JSON 仅限用户本人查看。
3. 新版 APK 直接扫码，核对地址后确认。也可粘贴 HTTPS 格式的 `quickLink`，或手动输入地址与码。v0.1.0 使用手动输入或旧版 `pairingLink`。两种链接都需保密。`pair --open` 同时会启动恢复守护。
4. 在已有原生会话发无副作用测试消息，电脑核对同一 ID 和回复。
5. APK 重开免密、移动数据访问、无害操作触发的权限审批分别验收。
6. 在隔离测试部署内重启它自己的隧道，确认固定地址和已存授权恢复；不要重启其他部署来测试。

逐项记录“已实测／失败／尚未实测”，不能用编译通过、模拟测试或另一套原型的结果替代。

## 6. 恢复、升级、卸载

按 `docs/troubleshooting.zh-CN.md` 处理。配置变更用 `stop` 和 `start --supervise` 加载。在运行 `scripts/Update.ps1` 或卸载前，请从托盘选择「退出面板」。点窗口的 × 会收进托盘。隧道换址不用重配。用 phones list/revoke 管理手机授权。

本地 uninstall 只移除本项目组件和自有状态，不删除官方桌面应用与云资源。删除云端资源需用户明确授权，并精确使用已保存的 Worker／KV 标识。换电脑重新部署、重新配对；官方会话和项目文件另行迁移。
