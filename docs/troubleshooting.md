# Troubleshooting

For the standalone installer, open **远程vibe → 重新检查**. The three rows show Desktop access, public relay and saved phone grants. The panel can take a moment to learn a newly published address.

| Symptom | Next step |
| --- | --- |
| The Cloudflare tab closed or the code expired | Use the authorization button again and confirm the new code. After signing in, select the account and deploy. A saved namespace is reused after a failed publish. |
| No workers.dev subdomain | Set up a free workers.dev subdomain in Workers & Pages, then retry with the same account. |
| Relay offline while Desktop works | Check the endpoint on mobile data. Pause, open **连接设置** and check the optional app proxy. For custom HTTPS, verify the panel's current gateway port and WebSocket forwarding. |
| Phone browser works but APK fails | Include the installed Android app in any per-app VPN rules. Test again without consuming a pairing code. |
| No alert while locked | Use Android v0.3.2+ and a v0.3.1+ gateway. Verify that Windows shows Ready. **••• → Reminders → Test alert** checks local notification display only. Check the Questions and approvals channel, lock-screen access, app-specific VPN routing and background limits. Allow background activity on Huawei. Reopen the app after a force stop or reboot. |
| Missing question card | Upgrade the gateway and APK to v0.3.1 or newer. Refresh Activity → Inbox. Cards require native structured requests. Reply to plain text in chat. Older Desktop versions may support only synchronous questions. |
| Inbox updates only on refresh | Forward the WebSocket upgrade, cookie and query for `/phone-api/live?deviceId=…`. Returning to the foreground reconnects and fetches open requests. |
| No confirmation after sending | Inspect the original conversation first. Only if the request is still open, choose “I checked, enable submission” and submit again. Drafts live in the current page and clear on reload or app exit. |
| Slow repeat opens after upgrading | Update both packages. A v0.2.0 Worker needs a [same-account redeploy](relay.md#cloudflare) to permit script and style caching. |
| `desktop_not_registered` | The fixed address has no route to the PC yet. Keep the service open, allow KV to update, then check tunnel registration. |
| `desktop_unreachable` | Check the PC gateway and tunnel. Managed Cloudflare checks for persistent failures. Existing pairing can be retained. |
| `invalid_gateway` | Check that the HTTPS origin returns device information at `/phone-api/info` and does not redirect to a login page. |
| Login startup shows a paused service | Choose **开启服务** once. A deliberate pause survives Windows sign-in. |
| Desktop asks you to sign in again or shows no projects | To avoid look-alike shortcuts, press **Win+R** and run `shell:AppsFolder\OpenAI.Codex_2p2nqsd0c76g0!App`. Check your usual account and projects. This ordinary launch may lack the phone interface. For phone access, use a companion build with Start menu activation. The original v0.3.1 Windows installer predates this fix. |

The [deployment guide](agent-setup.md) shows how to use the bundled runtime for diagnostics. The commands below are for source installations.

Run `node scripts/manage.mjs status --json`, then `doctor --json`. Inspect private `service.log` only locally. Do not post raw logs, pairing pages/configuration, tokens, project paths or conversation contents.

After an upgrade always use the stable `scripts/Manage.ps1` / `scripts/manage.mjs` entry: an old retained `dist/cli.mjs` is the rollback copy, not necessarily the active generation. Candidate preparation failure leaves the old service untouched; activation failure reports whether rollback really succeeded. `installation_rollback_failed` requires diagnosis and must not be described as recovered.

The recovery notice never resends a prompt. If a write result is uncertain, check the native conversation before choosing whether to send again; use the explicit “I checked the computer record” action only after review. Drafts/attachments defer a refresh. A companion process watchdog does not keep an offline/asleep PC reachable or fix an incompatible Desktop API.

| Symptom/code | Meaning and action |
|---|---|
| `service_not_running` / `service_start_failed` | Run start. Inspect private service.log. Check Node version, completed build, directory ACL and saved ports. |
| `desktop_normal_exit_required` | Desktop started without loopback CDP. Leave the service running and exit Desktop normally, including the tray icon, when convenient. The service reopens it with the interface enabled. While that instance is running, you can pause and resume the service independently. |
| `desktop_activation_unavailable` | Windows could not find the official Start menu registration. Check the Store installation for the current Windows user. |
| `desktop_activation_failed` | Windows could not activate the registered app. Check the **Win+R** entry above, then retry through the companion. If it fails again, record the app version and error code. |
| `desktop_profile_mismatch` | The `chatgpt-desktop.exe` alias can open a separate profile. Close only the confirmed alias window normally. Do not sign out of the original account or copy login files. |
| `desktop_not_installed` | Install and sign in to the official Windows app. Do not substitute Codex CLI. |
| `desktop_port_owner_invalid` | Port owner is not an official loopback-only Desktop process. Never kill it; inspect configuration and actual running app versions. |
| `UNSUPPORTED_DESKTOP_*` / manager/history error | Internal interface changed or no compatible local manager. Report app version and sanitized error. Maintainers own compatibility changes; do not patch installed application code. |
| Native handshake passes but doctor fails | A handshake/Agent socket is insufficient. Confirm `thread/list`, login and canonical history. |
| `relay_not_configured` | Set a provided HTTPS origin or deploy the Cloudflare provider. |
| `relay_unavailable` | Check endpoint identity, TLS/DNS, tunnel log, Worker registration and anonymous HTTP/WSS rejection separately. |
| `authentication_boundary_failed` | Reverse proxy exposed something other than the authenticated gateway. Fix routing; do not bypass the check. |
| `service_already_starting` | Another process owns the service lease. Wait and inspect status. Do not delete a live lease. A lease from a dead PID is recovered on next start. |
| `pairing_expired` / `pairing_locked` | Generate a fresh code with pair. Codes last 10 min; 20 wrong attempts lock that code. |
| `wrong_computer` | Endpoint device identity differs from pairing/saved identity. Correct the endpoint; do not ignore the mismatch. |
| `phone_not_authorized` | Expired/revoked phone credential or invalid session. App renews sessions from its Keystore credential; if revoked/expired, pair again. |
| Old conversation shows no history | Verify canonical history with opt-in native acceptance; use the full native history path, not renderer cache alone. |
| Phone works on Wi-Fi only | Test fixed HTTPS endpoint over mobile data. Check the user's network, not only the PC's loopback server. |
| Browser works but app reports connection closed | Tap **Test connection without pairing**. Check per-app VPN routing for the installed 远程vibe package. Different package IDs can have separate rules. |
| Uninstall returns `panel_still_running` | Right-click the tray icon and choose **退出面板** (Exit panel). The window's × button hides it in the tray. |
| Camera permission denied or scanning fails | Use the pairing QR, skip any APK download QR. Pasting the link or typing the origin and code works without camera permission. |
| Worker health works but UI fails | Health proves Worker reachability only. Check registration and `/phone-api/info`, then doctor and phone pairing. |
| Multiple app versions after Store update | Reuse an official running instance even if a newer package is registered; upgrade on the next normal exit. |
| WebView errors on an old Android | Update the system WebView. No Google services are required, but a modern browser engine is. |

Cloudflare recovery: the service restarts its owned cloudflared child and registers a new origin at the fixed Worker. KV changes may take roughly a minute to propagate. A worker cannot wake a sleeping/offline PC; keep the computer awake and the companion running. The dedicated Codex Phone launcher also enables an independent companion supervisor. CLI users opt in with `start --supervise`. Explicit stop/uninstall creates an owned stop marker so the supervisor does not resurrect the service. Windows logon startup is not installed.

Account authorization: use a fresh Wrangler login if a callback listener is gone. Missing `workers_scripts:write` is a Cloudflare authorization issue, not native Desktop failure. Never paste account tokens into a command body or public report. Check free-tier limits and provider availability before claiming zero-cost operation at arbitrary scale.

Windows implementation lessons: empty logs are valid; live log readers must allow sharing; owned child processes must retain exit status; duplicated starts must reuse authenticated control state. Do not restore the prototype's global HTTP hook, compiled-string patches, default Tauri Agent config, or private proxy/ports as a workaround.

For an issue, include OS, Node version, Desktop package version, relay type, error code and which acceptance step failed. Remove addresses, IDs, user names and content. [Security reports](../SECURITY.md) must not contain live credentials.
