# 远程vibe · codex-phone

### 电脑里的 Codex，装进口袋。

[English](README.md) · [Windows 安装包](https://github.com/SunS1eep1ng/codex-phone/releases/download/v0.3.1/RemoteVibe-v0.3.1-Setup.exe) · [Android APK](https://github.com/SunS1eep1ng/codex-phone/releases/download/v0.3.1/codex-phone-v0.3.1.apk) · [AI 部署指南](docs/agent-setup.zh-CN.md) · [排错](docs/troubleshooting.zh-CN.md)

**电脑上开个头，手机上接着聊，回到桌前继续同一条会话。**

远程vibe 把已有的 **Codex 桌面会话**带到 Android 手机。出门后补一句需求、看看实时回复、处理支持的工具审批。电脑继续使用原有账号、工具和项目文件执行任务。手机只接入 Codex 会话，电脑屏幕和鼠标键盘由你在本机使用。

首次配对后，点开手机应用就能继续。**手机无需登录 ChatGPT。**

**Codex 在另一条会话里问你问题？** 点顶部的「等你回答」，选一个方案、补充细节，点「提交回答」。电脑会收到这份回答，你手头的聊天草稿也还在。已经在电脑上答过的题，会从手机移除。

**活动 → 待办** 集中显示各会话的问题和审批。点开命令或文件请求查看详情，逐项决定。回到聊天，输入框上方会显示 Codex 正在读取文件、修改代码还是生成回复。

<p align="center">
  <img src="docs/screens/live.png" width="42%" alt="一边看文件读取进度，一边收到另一个会话的提问">
  <img src="docs/screens/questions.png" width="42%" alt="在同一张题卡中选择方案和输入补充要求">
</p>

*v0.3.1 窄屏浏览器截图，使用模拟会话。活动页的铃铛控制前台跨会话提醒。*

Windows 11 x64 · Android 8.0+ 与较新的系统 WebView · 自行部署 · MIT 开源

## 第一次用，下载两个文件

[v0.3.1 预发行版与 SHA-256](https://github.com/SunS1eep1ng/codex-phone/releases/tag/v0.3.1) 已包含 Windows 运行环境、隧道工具和签名 APK。电脑先装好并登录官方 Codex。手机准备好较新的系统 WebView。

1. **电脑双击安装包**，选择「安装并打开」→「设置连接」。无需另装 Node、Git 或 Android SDK。
2. **选外网入口**。使用 Cloudflare 时点「授权 Cloudflare」，在浏览器确认短码与权限，回面板核对账号，点「发布并启动」。向导在你的账号内创建 Worker 和 KV，使用免费额度。已有代理服务器可选「已有 HTTPS 中继」，按[中转指南](docs/relay.md)配置转发。
3. **等到「可以连接了」**。若提示重开 Codex，先保存工作，再从托盘正常退出一次。服务会自动重开。电脑点击「配对手机」，手机安装 APK 后点「扫码连接」，确认地址。
4. **试一条已有会话**。在「活动」里找到电脑刚才的任务，发一句话，回电脑检查同一条回复。再切到移动数据，重新打开手机应用。

以后从开始菜单打开「远程vibe」。勾选「登录 Windows 时启动」可让面板随用户登录进入托盘。手动暂停后会保留暂停状态。「我的手机」可以单独解除授权。更新或卸载时先从托盘退出面板，再打开安装包。卸载本机会移除本机授权，云端资源保留。

从旧原型迁移的用户请先看[并行验证和回退](docs/migration.md)。[实测范围](docs/compatibility.md) · [版本计划](docs/plan-v0.3.0.zh-CN.md)

**从 v0.3.0 升级**　从托盘退出面板，运行新版安装包并选「更新或修复」，手机覆盖安装新版 APK。沿用原来的公开版配对。使用项目自带的 v0.3.0 Worker 可以直接沿用。自建中继请确认支持 `/phone-api/live` 的 WebSocket 转发。

**从 v0.2.0 升级**　电脑从托盘退出面板后运行新版安装包，手机直接覆盖安装 APK，保留原配对。两端一起升级才能用到完整的新界面。旧版 Cloudflare Worker 会禁止缓存，若要复用界面脚本和样式，请在电脑暂停服务，依次点「连接设置」和「重新授权」，选回原账号后点「发布并启动」。[详细步骤](docs/relay.md#cloudflare)

## 从桌前出发，在手机上继续

1. **电脑上**，从开始菜单打开 **远程vibe**。点 **开启服务**，等面板显示 **可以连接了**。
2. **手机上**，首次使用时在电脑点 **配对手机**，在安卓端点 **扫码连接**。之后直接打开应用就可以继续。
3. **回到桌前**，在 Codex 打开同一条会话，查看手机上推进的工作。

### 在手机上切换模型

在 Android v0.3.3 中，点输入框下方的 **模型与推理** 或当前模型名，选模型和推理强度，再点 **应用**。列表来自电脑，只有支持的模型才显示 Ultra 或 Persistent。选择从下一条新消息起生效，主会话和侧聊分别记住设置，计划模式保持不变。顶部的 v0.3.1 APK 不含此功能。

### 锁屏时也能收到提问和审批

使用 **v0.3.2 及以上 Android 客户端**和 v0.3.1 及以上的电脑端。下方源码包含新版通知功能，顶部的 v0.3.1 APK 仅支持前台提醒。覆盖安装同一签名的新版 APK 可以保留配对。

1. 打开应用，选 **开启提醒** 并允许系统通知。也可以从右上角 **••• → 待办通知** 开启、测试或关闭。通知栏里的连接状态表示后台服务正在运行。
2. 锁屏或切换应用后，Codex 提问题卡、运行命令、修改文件或申请权限需要你决定时，手机会显示待办数量。点通知查看并处理，多个请求会一起列出。在电脑上处理后，手机同步撤下对应提醒。
3. 华为手机在「应用启动管理」中允许远程vibe 后台活动，再检查系统通知里的「提问和审批」与锁屏显示权限。省电限制可能延迟提醒。强行停止应用或重启手机后，重新打开应用恢复连接。

手机通过原有中继连接电脑，无需 Google 服务。普通聊天中的问句和任务完成消息不会触发这类系统通知。

### 接着聊电脑上的侧边聊天

打开主会话，点右上角的 **侧聊**，选中一条就能看历史、继续追问。新消息发到这条侧聊，点左上角的 **主会话** 即可返回。列表包含桌面仍可见的、与当前主会话关联的未归档侧聊，包括之前登录其他账号时创建的侧聊。标有「仅查看」的侧聊只能阅读。

侧聊功能需要使用当前源码构建的电脑端，原版 v0.3.1 安装包尚未包含这一功能。已有的 v0.3.1 APK 重开即可。要新建侧聊，请在电脑端输入 `/side`，然后在手机侧聊列表点刷新。

### 一次看完会话里的图片

在安卓端打开会话，点 **••• → 全部图片**。生成图和上传的参考图按从新到旧排列，每次最多传两张。点缩略图看原图，再点一次放大。中途关掉也没关系，下次打开会复用已缓存的图片。遇到断网，恢复后点 **重试** 就能补齐。

手机在应用私有目录加密缓存最多 512 MiB，空间用满时先移除最久没看的图片。点 **••• → 清除图片缓存** 可释放空间，电脑原图保留。打开会话仍需连接电脑。

### 一眼看清是否连通

Windows 面板分别显示桌面会话是否可读、外网入口是否连通、已有几台手机获得授权。托盘图标的绿点表示通过连接检查，橙点表示还在连接或需要处理，灰点表示服务已暂停。「已授权」是保存的设备记录，手机可以处于离线状态。

点 **×** 收到托盘，点托盘图标回到面板。**暂停服务** 会断开手机访问，保留已有授权和桌面会话。**退出面板** 只关闭管理窗口和托盘图标。安装程序保留原来的 **Codex Phone** 和 **Codex Phone Pair** 快捷方式。

### 在手机上找回刚才的工作

点输入栏下方的 **活动**，或者从侧栏进入。需要你审批或回复的会话排在最前面，正在执行的任务和最近更新的会话分组显示。点一行就能回到电脑上的原会话。底栏保留模型和推理强度，技能管理仍可从侧栏打开。

按项目名或会话标题搜索已加载的列表，用 **加载更早的会话** 扩展范围。有未发送的草稿或附件时会先提示你处理。点右上角刷新，底部会显示首屏请求耗时。这个数字包含网络和电脑处理时间。

只有收到桌面端明确的完成状态才显示「已完成」。返回前台会检查连接。网络恢复后若提示结果待核对，先查看原会话里的记录，避免重复发送。

| 你想做的事             | 用起来是什么样                                      |
| ---------------------- | --------------------------------------------------- |
| 离开电脑后继续推进工作 | 打开已有会话，任务仍在你的电脑上执行                |
| 随时补一句需求         | 聊天界面、流式回复，以及支持的权限审批              |
| 明天再打开应用         | 恢复已保存的配对授权和上次会话                      |
| 外出时找到自己的电脑   | 通过自有 Cloudflare 或反向代理的固定 HTTPS 入口连接 |
| 管理整套服务           | 专用开始菜单入口、诊断、手机授权及升级命令          |

使用时让电脑保持开机、联网，并运行接入服务。Codex 在这台电脑上完成实际工作。

## 从源码安装（可选）

### 让 AI agent 帮你部署

电脑准备好 Windows 11 x64、Git、Node **24.16.0 或更高版本**，以及已经登录的官方 Codex 桌面应用。手机需要 Android API 26+ 和较新的系统 WebView，直接从 Releases 安装 APK 即可。

把这段发给电脑上的 AI agent：

> 帮我部署 https://github.com/SunS1eep1ng/codex-phone 。阅读 AGENTS.md 和 docs/agent-setup.zh-CN.md，检查环境，复用我已安装的官方 Codex 桌面应用，使用独立私有状态目录。按我的网络环境选择 Cloudflare 或自有 HTTPS 中转，完成配置、执行 doctor，并引导我配对手机，验证两端能继续同一条会话。

Agent 负责准备安装和配置；需要账号授权时由你完成，最后在手机上安装并配对。

### 也可以自己安装

在 PowerShell 运行：

```powershell
git clone https://github.com/SunS1eep1ng/codex-phone.git
Set-Location codex-phone
.\scripts\Install.ps1
```

把仓库放在固定位置，它提供安装引导和管理入口。私有配置与手机授权另外保存在 `%LOCALAPPDATA%\codex-phone`。

**选择连接方式。** 使用 Cloudflare 时，登录你自己的账号并部署：

```powershell
npx wrangler login
npx wrangler whoami
node scripts/manage.mjs relay cloudflare deploy --account YOUR_ACCOUNT_ID
```

命令会在你的账号下创建 Worker 和 KV。Worker 提供固定入口，项目管理的隧道负责连接电脑；隧道地址改变后，入口自动更新目标，手机继续使用原来的地址。

已有 HTTPS／WSS 反向代理时，将它指向配置中保存的网关回环端口，再设置公开入口：

```powershell
node scripts/manage.mjs setup --endpoint https://YOUR_GATEWAY
```

Cloudflare 配置和 nginx 示例见[中转指南](docs/relay.md)。

配置好中继后，打开 **远程vibe**，点 **开启服务**。首次使用时，按面板提示正常退出一次 Codex，包括托盘图标。服务会重新打开它。需要使用命令行时，可以按顺序运行以下命令。

```powershell
node scripts/manage.mjs start --supervise
node scripts/manage.mjs doctor --json
node scripts/manage.mjs pair --open
```

### 在 Android 手机上配对

1. 从 [Releases](https://github.com/SunS1eep1ng/codex-phone/releases) 下载并安装签名 APK；每个发行版附有 SHA-256 校验值。
2. 在电脑上点 **配对手机**。如果已经运行 `pair --open`，直接扫打开的页面即可。新版安卓应用点 **扫码连接**，扫描二维码，核对地址后点 **确认连接**。也可以粘贴配对链接，或手动输入入口地址和 8 位码。配对码 10 分钟有效、仅能使用一次。生成新码会让旧码失效。
3. 打开已有会话发一条消息，在电脑上查看同一条回复，再试一次关闭重开应用和移动数据连接。

配对完成，这部手机就是你随身的 Codex 会话入口。

首次连接后，窄屏会展开电脑会话列表。选中项目下的对话即可继续。再次打开时优先回到上次会话。右上角的 **•••** 可以查看入口、重连或解绑。回复中的代码支持一键复制，超宽表格和代码块可以单独左右滑动。

使用按应用分流的 VPN 时，请把新安装的「远程vibe」加入代理列表。确认页的「仅检测连接」会核对电脑身份，保留配对码供稍后使用。

## 日常使用与恢复

手机凭证由 Android Keystore 加密保存，重开应用会恢复认证和上次会话。接入服务负责隧道与原生连接的重连；守护进程会在接入服务意外退出后恢复它。

连接中断后，恢复流程从桌面端读取最新历史与待审批事项，并保护尚未发送的草稿。某次发送结果不确定时，先核对电脑上的记录，再在恢复提示中确认，之后再决定是否重新发送同一请求。

| 命令                                             | 用途                         |
| ------------------------------------------------ | ---------------------------- |
| `node scripts/manage.mjs status --json`          | 查看服务状态                 |
| `node scripts/manage.mjs doctor --json`          | 检查桌面会话访问、中转及认证 |
| `node scripts/manage.mjs pair --open`            | 打开新的配对页               |
| `node scripts/manage.mjs phones list --json`     | 查看已授权手机               |
| `node scripts/manage.mjs phones revoke PHONE_ID` | 撤销手机授权并断开其现有连接 |
| `node scripts/manage.mjs relay check --json`     | 检查中转健康状态             |
| `node scripts/manage.mjs stop`                   | 停止接入服务及恢复守护       |
| `node scripts/manage.mjs uninstall`              | 卸载本地安装                 |

**升级或卸载前**，请在托盘右键选择 **退出面板**。升级时更新仓库，运行 `scripts/Update.ps1`，再执行 `doctor`。安装器先在独立目录准备依赖、构建和测试，再切换版本。激活失败时回退旧版本，保留设备身份与手机授权。

需要进程级网络代理时，先 `stop`，再使用 `setup --proxy http://YOUR_PROXY:PORT` 和 `start --supervise`。也可在面板暂停后打开「连接设置」修改代理。命令的结构化结果包含 `status`、`code` 和相关 `next` 操作，详见[部署指南](docs/agent-setup.zh-CN.md)。

## 工作原理

```mermaid
flowchart LR
  Phone[Android 应用] -->|HTTPS / WSS| Relay[你的固定 HTTPS 入口]
  Relay --> Gateway[本机认证网关]
  Gateway --> UI[会话界面和服务器]
  UI --> Agent[本机 Node Agent]
  Agent -->|回环 CDP| Desktop[Codex 桌面应用]
  Desktop --> Files[工具与项目文件]
```

网关负责配对及 HTTP／WebSocket 认证，本机 Node Agent 将手机会话界面接入 Codex 桌面应用。桌面接口和管理接口监听本机回环，公开入口经由认证网关转发。[架构与隐私](docs/architecture.md)介绍了数据路径、中转信任关系和凭证管理。

## 开发、兼容与项目资料

```powershell
npm ci
npm run build
npm test
npm run audit:publish
```

测试使用临时状态和模拟服务，覆盖认证、重连、请求去重、历史与审批转发、生命周期恢复及升级回退。[兼容记录](docs/compatibility.md)分别列出已测试版本和桌面／手机实机验收情况。当前主要使用流程面向 Windows 11 x64 与 Android，一台电脑配一部手机。

- [AI 部署指南](docs/agent-setup.zh-CN.md)：安装顺序、配置与管理。
- [排错指南](docs/troubleshooting.zh-CN.md)：诊断与恢复步骤。
- [Android 构建与签名](android/README.md)：自行构建 APK；CI 生成未签名构建，发行 APK 在本地签名。
- [更新记录](CHANGELOG.md)：版本变化与恢复机制改进。

codex-phone 是采用 MIT 许可证的独立 Codex 桌面配套项目。它复用 [YusenDu/codex-remote-bridge](https://github.com/YusenDu/codex-remote-bridge) 固定 **v0.1.101** 的界面、服务器和 Agent 协议，原始项目为 [friuns2/codexui](https://github.com/friuns2/codexui)。本项目新增原生 Node Agent、认证网关、Android 配对客户端、中转提供者，以及安装与恢复管理。版本和校验值见 [upstream.lock.json](upstream.lock.json)，来源说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

[MIT 许可证](LICENSE) · [安全说明](SECURITY.md) · [发布流程](docs/releasing.md)
