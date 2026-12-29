# 远程vibe (RemoteVibe) · codex-phone

### Your Codex sessions. Now in your pocket.

[简体中文](README.zh-CN.md) · [Windows installer](https://github.com/SunS1eep1ng/codex-phone/releases/download/v0.3.1/RemoteVibe-v0.3.1-Setup.exe) · [Android APK](https://github.com/SunS1eep1ng/codex-phone/releases/download/v0.3.1/codex-phone-v0.3.1.apk) · [Agent setup](docs/agent-setup.md) · [Troubleshooting](docs/troubleshooting.md)

**Start at your desk. Continue on your phone. Pick up the same conversation when you return.**

codex-phone brings your existing **Codex Desktop conversations** to Android. Send a follow-up, watch replies arrive, and handle supported tool approvals while your computer runs the work with its existing account, tools and project files.

Pair your phone once, then open the app whenever you want to check in. **Your phone needs no ChatGPT login.**

**A question just came in from another thread?** Tap the banner, pick an option, add details and send the answers back to that thread. Your chat draft stays in place. Answer on the computer and the card clears from your phone.

Open **Activity → Inbox** to review questions and approvals across conversations. Check the command or requested changes before deciding. Back in chat, look above the composer to see when Codex is reading a file, editing code or writing a reply.

<p align="center">
  <img src="docs/screens/live.png" width="42%" alt="A question from another thread arrives while Codex reads a file">
  <img src="docs/screens/questions.png" width="42%" alt="Pick an option and add details on a single question card">
</p>

*v0.3.1 in a narrow browser with simulated conversations. The bell in Activity toggles foreground alerts.*

Windows 11 x64 · Android 8.0+ with a modern WebView · Self-hosted · MIT

## Start with two downloads

The [v0.3.1 prerelease and checksums](https://github.com/SunS1eep1ng/codex-phone/releases/tag/v0.3.1) include a standalone Windows installer and a signed Android APK. Sign in to official Codex Desktop first. The Windows panel currently uses Chinese labels.

1. **Double-click the installer.** Choose **安装并打开** (Install and open) → **设置连接** (Set up connection). Node, Git and Android build tools are unnecessary on the end user's PC.
2. **Choose a relay.** Select **授权 Cloudflare** (Authorize), approve Wrangler's device code in your browser, check the account, then select **发布并启动** (Deploy and start). This creates a Worker and KV namespace under your own account and can use the free tier. Alternatively, choose **已有 HTTPS 中继** and [configure your existing reverse proxy](docs/relay.md).
3. **Wait for 可以连接了** (Ready). If asked, save your work and exit Codex normally from its tray icon once. The companion will reopen it. Choose **配对手机** on the PC and **Scan QR code** in the Android app. Confirm the address.
4. **Open Activity**, choose a recent Desktop conversation and send a follow-up. Check the reply in the same thread on the PC. Reopen the app on mobile data.

Find **远程vibe** in Start. Enable **登录 Windows 时启动** to launch in the tray at sign-in. Paused access stays paused. **我的手机** lets you revoke individual phones. To update or remove the installation, exit the panel from its tray menu and reopen Setup. Removal clears local grants and leaves cloud resources in your account.

[Migration and rollback](docs/migration.md) · [Tested configurations](docs/compatibility.md) · [v0.3.0 plan (Chinese)](docs/plan-v0.3.0.zh-CN.md)

**Upgrading from v0.3.0** — Exit the tray panel, choose **更新或修复** in the new installer and install the APK over the existing app. Keep the same public-edition pairing and v0.3.0 Worker. Custom relays should forward WebSockets on `/phone-api/live`.

**Upgrading from v0.2.0** — Exit the Windows tray panel, run Setup and install the new APK over the old one to retain pairing. Upgrade both ends to get the new controls. To enable static file reuse on Cloudflare, pause access, choose **连接设置 → 重新授权**, select your original account and choose **发布并启动** again. The previous Worker blocks caching. [Relay details](docs/relay.md#cloudflare)

## From desk to pocket and back

1. **On Windows**, open **远程vibe** from Start, choose **开启服务** (Start service) and look for **可以连接了** (Ready).
2. **On Android**, pair once using **配对手机** (Pair phone) on the PC and **扫码连接** (Scan QR) on the phone. Reopen the app to keep going over Wi-Fi or mobile data.
3. **Back at your desk**, open the same conversation in Codex and review what changed.

### Switch models on your phone

In Android v0.3.3, tap **Model & reasoning** or the current model below the composer. Choose a model and reasoning level, then tap **Apply**. Desktop supplies the list, including Ultra and Persistent on supported models. Your choice applies to the next message, stays separate for each chat and side chat, and leaves Plan mode unchanged. The v0.3.1 APK above lacks this picker.

### Get notified when Codex needs a decision

Use **Android v0.3.2 or newer** with a v0.3.1 or newer PC gateway. The current source includes background reminders. The v0.3.1 APK linked above supports foreground alerts only. Install an update signed by the same key over your existing app to keep your pairing.

1. Choose **Enable** when prompted and allow notifications. Use **••• → Reminders** to enable, test or turn them off. An ongoing notification shows connection status.
2. Lock the phone or switch apps. When Codex requests an answer, command approval, file change or permissions, tap the notification to review it. Multiple requests open the inbox together. A decision on the PC clears the corresponding reminder after sync.
3. On Huawei phones, allow background activity under App launch and enable lock-screen notifications for **Questions and approvals**. Power saving can delay delivery. Reopen the app after a force stop or reboot.

The app uses your existing relay and works without Google services. Notifications show counts only. Ordinary chat messages and task completions do not trigger these alerts.

### Continue a Desktop side chat

Open a conversation and tap **Side** in the top right. Choose a side chat to read its history and send a follow-up there. Tap **Main** in the top left to return. The list includes unarchived side chats that Desktop still shows for this conversation, including those created under a previous account. Chats marked **Read only** cannot accept replies.

Use a Windows companion built from the current source for this feature. The original v0.3.1 installer predates it. Reopen the existing v0.3.1 Android app after updating the PC. To start a new side chat, enter `/side` on Desktop, then refresh the list on your phone.

### Browse the images in a conversation

On Android, open a conversation and tap **••• → All images**. Generated images and uploaded references appear newest first, with up to two transfers at a time. Tap a thumbnail to open the original, then tap again to zoom. Reopening the gallery reuses cached images. Tap **Retry** after an interruption to fill in the gaps.

Android keeps up to 512 MiB of encrypted images in private app storage and evicts the least recently used copies first. **••• → Clear image cache** frees space while preserving originals on your PC. Opening a conversation still requires a connection to your PC.

### See the connection at a glance

The Windows panel checks native conversation access and the public relay separately. The tray dot turns green after verification, amber while connecting or when action is needed, and gray when paused. The device count shows saved authorizations. A phone can be authorized while offline. Remote access covers Codex conversations and supported approvals. Your keyboard, mouse and screen stay local.

Click **×** to hide the window, then click the tray icon to bring it back. **暂停服务** (Pause service) disconnects phone access and preserves pairings and Desktop conversations. **退出面板** (Exit panel) closes the window and tray icon while leaving the service unchanged. The earlier **Codex Phone** and **Codex Phone Pair** shortcuts remain available.

### Find your latest work

Tap **Activity** below the composer or in the sidebar. Approvals and questions appear first, followed by running tasks and recent updates across projects. Tap any row to open that same Desktop thread. The phone toolbar keeps the model and reasoning controls. Skills remain in the sidebar.

Search loaded conversations by title or project and choose **Load older conversations** to extend the list. The app protects unsent drafts and attachments before switching threads. Refresh from the top right to see the first page's request duration at the bottom, including both network and PC time.

Completed tasks require an explicit outcome from Desktop. Returning to the app triggers a connection check. If a send is unconfirmed after a disconnect, check the thread before sending again.

For example: ask Codex to investigate a bug on your computer, check its findings from your phone, send “apply the second approach,” and review the resulting changes when you get back.

| What you want to do               | What you get                                                                |
| --------------------------------- | --------------------------------------------------------------------------- |
| Continue work away from your desk | Your existing conversations, with execution on your computer                |
| Send the next instruction         | A chat interface with streaming replies and supported approvals             |
| Open the app again tomorrow       | Saved pairing credentials and the last conversation                         |
| Reach your computer while out     | A fixed HTTPS entry through your own Cloudflare account or reverse proxy    |
| Manage your installation          | Start-menu shortcuts, diagnostics, phone authorization and upgrade commands |

Keep your computer powered on, online, and running the companion. It remains the place where Codex executes your tasks.

## Optional source install

### Let your AI agent handle setup

Have Windows 11 x64, Git, Node **24.16.0 or newer**, and a signed-in official Codex Desktop app ready. On your phone, use Android API 26+ with an up-to-date system WebView; install the APK directly from Releases.

Give your local AI agent this request:

> Deploy https://github.com/SunS1eep1ng/codex-phone for me. Read AGENTS.md and docs/agent-setup.md, check my environment, and use my installed Codex Desktop with a separate private state directory. Help me choose Cloudflare or my own HTTPS relay, configure the installation, run doctor, and guide me through phone pairing and continuing the same conversation on both devices.

The agent prepares the installation. You complete account authorization when prompted and install/pair the phone app.

### Or install it yourself

Run in PowerShell:

```powershell
git clone https://github.com/SunS1eep1ng/codex-phone.git
Set-Location codex-phone
.\scripts\Install.ps1
```

Keep this checkout in a stable location: it provides the bootstrap and management entry points. Private settings and phone authorizations live separately in `%LOCALAPPDATA%\codex-phone`.

**Choose your connection.** With Cloudflare, authorize your own account and deploy:

```powershell
npx wrangler login
npx wrangler whoami
node scripts/manage.mjs relay cloudflare deploy --account YOUR_ACCOUNT_ID
```

This creates a Worker and KV namespace in your account. The Worker provides a fixed address while the managed tunnel connects it to your computer and updates its destination when the tunnel address changes.

Already have an HTTPS/WSS reverse proxy? Point it at the gateway's saved loopback port and set your public entry:

```powershell
node scripts/manage.mjs setup --endpoint https://YOUR_GATEWAY
```

See the [relay guide](docs/relay.md) for Cloudflare configuration and an nginx example.

Open **远程vibe** and choose **开启服务**. If the panel asks you to restart Codex, exit Codex normally once, including its tray icon. The service will reopen it with the local interface enabled. The command-line equivalent is below.

```powershell
node scripts/manage.mjs start --supervise
node scripts/manage.mjs doctor --json
node scripts/manage.mjs pair --open
```

### Pair on Android

1. Download and install the signed APK from [Releases](https://github.com/SunS1eep1ng/codex-phone/releases). SHA-256 checksums are included with each release.
2. Choose **配对手机** on the PC or use the existing page from `pair --open`. Tap **Scan QR code** in the new Android app, scan the code and confirm the address. You can also paste the pairing link or enter the gateway and 8-digit code. The code expires in 10 minutes and works once. Generating a new code invalidates the previous one.
3. Open an existing conversation and send a message. Check the same reply on Desktop, then try closing/reopening the app and connecting over mobile data.

Your phone is now your pocket entry to the conversations on that computer.

The phone opens your desktop conversation list on first connection, then returns to the last thread. Tap **•••** to see the gateway, reconnect or unpair. Copy code directly from a reply and swipe across long lines or wide tables without shifting the conversation.

If your VPN routes selected apps, add 远程vibe to its list. **Test connection without pairing** checks the gateway identity and leaves the one-time code unused.

## Daily use and recovery

Pairing credentials are encrypted with Android Keystore. Reopening the app restores authentication and the last conversation. The companion can reconnect the tunnel and native connection; the supervisor recovers the companion process after an unexpected exit.

After a connection interruption, the recovery flow reads the latest conversation history and pending approvals from Desktop, preserving unsent drafts. If a send's outcome is uncertain, review the computer's record and acknowledge it in the recovery notice before sending the same request again.

| Command                                          | Use it for                                                   |
| ------------------------------------------------ | ------------------------------------------------------------ |
| `node scripts/manage.mjs status --json`          | Current service status                                       |
| `node scripts/manage.mjs doctor --json`          | Desktop conversation access, relay and authentication checks |
| `node scripts/manage.mjs pair --open`            | A fresh pairing page                                         |
| `node scripts/manage.mjs phones list --json`     | Authorized phones                                            |
| `node scripts/manage.mjs phones revoke PHONE_ID` | Revoke a phone and close its active connections              |
| `node scripts/manage.mjs relay check --json`     | Relay health                                                 |
| `node scripts/manage.mjs stop`                   | Stop the companion and its recovery supervisor               |
| `node scripts/manage.mjs uninstall`              | Remove the local installation                                |

**Before upgrading or uninstalling**, select **退出面板** in the tray menu. To upgrade, update the bootstrap checkout, run `scripts/Update.ps1`, then run `doctor`. The installer prepares dependencies, builds and tests the candidate in a separate generation before switching. Failed activation rolls back to the previous generation and retains device identity and paired phones.

For a process-local network proxy, pause the service and open **连接设置** or run `stop`, `setup --proxy http://YOUR_PROXY:PORT` and `start --supervise` in order. Structured command results include `status`, `code` and relevant `next` actions. See the [deployment guide](docs/agent-setup.md).

## Under the hood

```mermaid
flowchart LR
  Phone[Android app] -->|HTTPS / WSS| Relay[Your fixed HTTPS entry]
  Relay --> Gateway[Authenticated local gateway]
  Gateway --> UI[Conversation UI and server]
  UI --> Agent[Local Node Agent]
  Agent -->|Loopback CDP| Desktop[Codex Desktop]
  Desktop --> Files[Your tools and project files]
```

The gateway handles pairing and authenticated HTTP/WebSocket access. The local Node Agent connects the conversation interface to Codex Desktop. Desktop and control interfaces stay on loopback; the public entry routes through the authenticated gateway. Read [architecture and privacy](docs/architecture.md) for the data path, relay trust model and credential handling.

## Build, compatibility and project notes

```powershell
npm ci
npm run build
npm test
npm run audit:publish
```

Tests cover authentication, reconnects, request deduplication, history and approval forwarding, lifecycle recovery and upgrade rollback, using temporary state and simulated services. The [compatibility record](docs/compatibility.md) tracks tested versions and Desktop/phone acceptance separately. The current platform focus is Windows 11 x64 and Android, with one computer and one phone in the primary workflow.

- [AI deployment guide](docs/agent-setup.md): setup order, configuration and management.
- [Troubleshooting](docs/troubleshooting.md): diagnostics and recovery steps.
- [Android build and signing](android/README.md): build the APK yourself; CI produces unsigned builds and release APKs are signed locally.
- [Changelog](CHANGELOG.md): changes and recovery improvements.

codex-phone is an independent, MIT-licensed companion for Codex Desktop. It builds on the pinned **v0.1.101** UI, server and Agent protocol from [YusenDu/codex-remote-bridge](https://github.com/YusenDu/codex-remote-bridge), originally [friuns2/codexui](https://github.com/friuns2/codexui). This project adds the native Node Agent, authenticated gateway, Android pairing client, relay providers, installation and recovery management. Versions and checksums are recorded in [upstream.lock.json](upstream.lock.json); attribution is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

[MIT license](LICENSE) · [Security](SECURITY.md) · [Release procedure](docs/releasing.md)
