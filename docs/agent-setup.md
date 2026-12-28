# AI agent deployment runbook

Read `AGENTS.md`, then this file. Use the user's own installation. Source commands run from the checkout root. Keep deployment-specific choices in settings.

## Default path for v0.3.1

Keep the existing public-edition state, pairing and relay when upgrading from v0.3.0. In a test thread, check that a native structured question appears under Activity → Inbox. Have the user submit once on the phone and verify the same thread on Desktop. Answer the next question on Desktop and check that the phone clears the card. Inspect the thread before retrying an unconfirmed submission. Leave answers and approval decisions to the user.

Use the [installer and signed APK](https://github.com/SunS1eep1ng/codex-phone/releases/tag/v0.3.1) for an ordinary PC. Verify both downloads against SHA256SUMS. Setup includes Node, Wrangler, cloudflared and the Windows panel. Follow the four steps in [Quick start](../README.md#start-with-two-downloads). A person approves the account, normally exits Desktop if prompted and pairs the phone. Check the native thread and external connection separately. Use the original Windows installer for repair and removal. Check [migration](migration.md) before replacing any previous route.

For a v0.2.0 upgrade, keep the state directory and install both packages in place. A previously deployed Cloudflare Worker continues to block static caching. Explain the [optional same-account redeploy](relay.md#cloudflare) before changing cloud resources. Check that the fixed origin stays the same and the existing grant renews.

For diagnostics without a checkout or system Node, run the following in PowerShell after setup.

```powershell
$state = Join-Path $env:LOCALAPPDATA 'codex-phone'
$root = (Get-Content -LiteralPath (Join-Path $state 'install\active.json') -Raw -Encoding UTF8 | ConvertFrom-Json).root
& (Join-Path $root 'runtime\node.exe') (Join-Path $root 'scripts\manage.mjs') --state $state doctor --json
```

The remaining instructions are for building and managing a source installation.

## 1. Preflight

1. Check Windows x64, `node --version` (>=24.16.0), Git and a signed-in official Codex Desktop installation. Do not read or copy OpenAI auth files.
2. Inspect an existing codex-phone state/`status` before installing again. Preserve it for upgrades. A separate test deployment must use `--state` or `CODEX_PHONE_STATE` and independent relay resources.
3. Ask only for facts that cannot be discovered: outside-network access, owned HTTPS/WSS endpoint versus Cloudflare, optional process-local proxy. Do not assume a proxy port or require a paid domain.
4. Read `docs/compatibility.md`. An untested version is not automatically supported; a failed capability probe is a compatibility issue, not a reason to patch Desktop.

## 2. Prepare locally

```powershell
.\scripts\Install.ps1
```

The installer prepares dependencies, builds the Windows panel with the system .NET Framework compiler, runs checks and creates the **远程vibe** Start shortcut. Keep the checkout for management commands and upgrades. The installation owns its computer ID, local administrator and Agent secrets, and private state directory. Repeat installs preserve identity, authorized phones and settings. The Android user only needs the signed APK.

## 3. Configure the user's relay

Cloudflare: prepare the deployment, then run `npx wrangler login` and let the human authorize in the browser. Use current Wrangler options/authorization, including script publishing and KV permissions. If the human's OAuth callback fails because its listener exited, start a fresh login and give a fresh link/code. Expired codes must not be reused.

Run `npx wrangler whoami` to discover account choices. If multiple accounts are present, ask the user which one. Never paste OAuth tokens into chat, logs or Git. Then:

```powershell
node scripts/manage.mjs relay cloudflare deploy --account USER_ACCOUNT_ID --json
```

The command generates a Worker name, creates a namespace unless one is explicitly provided, publishes the checked-in Worker template and sets a random registration secret. Runtime Wrangler configuration lives outside Git. Retrying the same command reuses saved resources. A new account/domain/payment is a human decision; default to free services without buying or upgrading anything.

Provided HTTPS: use `setup --endpoint https://USER_ORIGIN`; help the user configure their existing proxy according to `docs/relay.md`. Only the gateway port may be forwarded. Port numbers are discovered in private `config.json`; never publish that file. The control interface and Desktop CDP are local only. Proxy Host rewriting must not grant authorization.

An optional `setup --proxy http://USER_PROXY:PORT` affects project processes; do not alter system settings. On errors, test computer and phone separately. A phone reaching a Worker health route does not prove the computer can reach it.

## 4. Start and diagnose

```powershell
node scripts/manage.mjs start --supervise --json
node scripts/manage.mjs doctor --json
```

Use structured fields, not string matching localized shell output. Exit 0 = success, 2 = human action/unfinished readiness, 1 = failed operation. `status` describes service state; `doctor` must confirm native `thread/list`, endpoint identity and rejection of anonymous HTTP and WSS.

If Desktop already has a verified loopback CDP connection, pause and resume the companion independently. Reuse that instance even if the Store has registered a newer version. If Desktop started without the interface, leave the service running and let the user **exit Desktop normally, including the tray icon**, when convenient. Never force-close Desktop or a foreign port owner.

The original v0.3.1 Windows installer predates this fix. With the updated companion, once Desktop exits, the service calls `IApplicationActivationManager` with the registered Start menu ID `OpenAI.Codex_2p2nqsd0c76g0!App` and loopback parameters. Avoid the internal EXE and the `chatgpt-desktop.exe` alias. The alias can open a separate profile even under the same package identity. Verify the usual account and projects, then check native `thread/list`. See [activation errors](troubleshooting.md).

A failed native manager/module/history probe means unsupported Desktop internals. Record the version/error without conversation contents. Stop diagnosis at that boundary; do not silently substitute CLI sessions, independent APIs, credential extraction or source patches.

## 5. Human phone acceptance

1. Download the signed public APK from this repository's release; verify SHA-256. The APK has no preset gateway. API 26 is an installation minimum, not a promise about old WebView compatibility.
2. Select **配对手机** in the 远程vibe panel or run `pair --open` once. Each new code invalidates the previous one. Keep the QR, link, code and JSON private.
3. With the new APK, scan the QR inside the app and confirm the gateway. Alternatively paste the HTTPS `quickLink` or use the address and code. The v0.1.0 APK accepts manual entry or the legacy `pairingLink`. Keep both links private. Opening the local pairing page with `--open` also starts the supervisor.
4. Choose an existing native conversation, send a harmless test message, and verify the same native ID and reply on Desktop.
5. Close/reopen APK without a password; test mobile data; deliberately exercise a permission request with an innocuous operation and confirm the approval is reflected on Desktop.
6. For an isolated acceptance deployment, restart its own tunnel and verify that the fixed address and saved phone authorization recover. Never restart another deployment for this check.

Record each check as tested, failed or not tested. Do not infer phone runtime behavior from compilation, mock tests or a different prototype.

## 6. Recovery, upgrade and removal

Use `docs/troubleshooting.md`. Configuration changes require `stop` and `start --supervise`. Before upgrading with `scripts/Update.ps1` or uninstalling, exit the panel via its tray menu. Closing the window hides it. Use `phones list/revoke` to manage authorization. Pair again if the phone loses authorization or the computer identity changes.

Local `uninstall` removes owned project state/shortcuts, not official Desktop or cloud resources. Cloud deletion is separate and must target exact saved Worker/KV resources with explicit user authorization. On another computer, deploy and re-pair. Moving official conversations and project files is a separate user task.
