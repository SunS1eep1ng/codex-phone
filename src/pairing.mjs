import qr from "qrcode-generator";
import { httpsOrigin } from "./state.mjs";

const escape = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function pairingLink({ endpoint, deviceId, code }) {
  if (
    !/^[A-Za-z0-9._:-]{1,128}$/.test(deviceId || "") ||
    !/^[0-9]{8}$/.test(code)
  )
    throw Error("INVALID_PAIRING_DATA");
  // URL fragments stay on the phone, out of relay requests and access logs.
  return httpsOrigin(endpoint) + "/pair#" + code + "." + deviceId;
}

const mark = `<svg class="logo" viewBox="0 0 64 64" aria-hidden="true">
<defs><linearGradient id="vibe" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#2857ed"/><stop offset="1" stop-color="#14b8a6"/></linearGradient></defs>
<rect width="64" height="64" rx="16" fill="url(#vibe)"/>
<path d="M15 20 L26 44 Q28 48 31 44 L44 24" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
<circle cx="50" cy="14" r="4" fill="#fff"/></svg>`;

// A system scanner may open HTTPS in a browser. Hand off on an explicit tap
// only. The phone application can decode the QR offline without this page.
export const handoffPage = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>远程vibe</title><style>
:root{color-scheme:light dark}body{display:grid;place-content:center;margin:0;min-height:94vh;padding:0 24px;font:16px/1.6 system-ui;text-align:center}
main{max-width:380px;overflow-wrap:anywhere}h1{letter-spacing:-.04em;margin:10px 0 0}.logo{width:64px;height:64px}p{opacity:.75}
a{display:block;padding:14px;color:white;background:#2857ed;text-decoration:none;border-radius:30px;font-weight:600}a[hidden]{display:none}
@media(prefers-color-scheme:light){body{color:#162338;background:white}}
</style></head><body><main>${mark}<h1>远程vibe</h1><p id="host"></p><a id="open" hidden></a><p id="hint"></p></main>
<script>
const parts=/^#([0-9]{8})[.]([A-Za-z0-9._:-]{1,128})$/.exec(location.hash);
history.replaceState(null,"","/pair");
const zh=navigator.language.startsWith("zh"),button=document.getElementById("open");
document.getElementById("host").textContent=location.host;
if(parts&&location.protocol==="https:"){
  button.href="codexphone-public://pair?"+new URLSearchParams({gateway:location.origin,code:parts[1],device:parts[2]});
  button.textContent=zh?"在应用中确认配对":"Continue in app";button.hidden=false;
}
document.getElementById("hint").textContent=zh?"也可以在「远程vibe」中直接扫码，继续电脑上的 Codex 会话。":"You can also scan the pairing code in 远程vibe to continue Codex conversations from your PC.";
</script></body></html>`;

// Encode locally. The four-module quiet zone is part of the image.
export function pairingQR(link) {
  const matrix = qr(0, "M");
  matrix.addData(link, "Byte");
  matrix.make();
  return matrix.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
}

export function pairingPage(result) {
  const link = pairingLink(result);
  if (!Number.isSafeInteger(result.expiresAt))
    throw Error("INVALID_PAIRING_EXPIRATION");
  const say = (zh, en) =>
    `<span lang="zh">${zh}</span><span lang="en">${en}</span>`;
  const copy = (id, zh, en) =>
    `<button type="button" data-copy="${id}">${say(zh, en)}</button>`;
  return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>远程vibe · 配对手机</title>
<script>document.documentElement.lang=navigator.language.startsWith("zh")?"zh":"en"</script>
<style>
*{box-sizing:border-box}html[lang=zh] [lang=en],html[lang=en] [lang=zh],[hidden]{display:none!important}
:root{color-scheme:light dark;--bg:#f2f5fa;--ink:#162338;--hint:#52647a;--card:#fff;--line:#dce4ed;--teal:#006b5a;--soft:#dcf7ee}
body{margin:0;min-height:100vh;background:radial-gradient(ellipse at 15% 10%,#2857ed12,transparent 50%),var(--bg);color:var(--ink);font:16px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;display:grid;place-items:center;padding:28px}
main{width:min(100%,884px);min-width:0}header,.row,footer{display:flex;align-items:center;justify-content:space-between;gap:12px}header{margin-bottom:24px;font-size:19px;font-weight:650;letter-spacing:-.4px}header b{display:flex;align-items:center;gap:10px}
.logo{width:40px;height:40px}
section{display:grid;grid-template-columns:1fr 312px;align-items:center;gap:42px;border:1px solid var(--line);background:var(--card);padding:46px;border-radius:28px;box-shadow:0 16px 48px #1623330a}
article{min-width:0}h1{margin:10px 0 6px;letter-spacing:-.03em;line-height:1.24;font-size:clamp(28px,4vw,38px)}p{margin:0 0 26px;color:var(--hint)}small,footer{color:var(--hint);font-size:14px}small{display:block;margin-bottom:4px}strong{font-size:30px;letter-spacing:.1em;font-variant-numeric:tabular-nums}code{display:block;overflow-wrap:anywhere;user-select:all;font:15px/1.5 Consolas,monospace}
.pc{display:flex;gap:7px;align-items:center;color:var(--teal);font-weight:600;overflow-wrap:anywhere}.pc svg{flex:none}
.manual{border-top:1px solid var(--line);padding-top:18px}.manual .row{margin-top:12px;flex-wrap:wrap}button{font-size:14px;line-height:1.5;font-family:inherit;font-weight:600;cursor:pointer;color:var(--ink);border:1px solid var(--line);border-radius:12px;background:var(--card);padding:10px 15px}button:hover,button:focus-visible{border-color:var(--teal);color:var(--teal)}
aside{text-align:center;min-width:0}#qr{margin:auto;background:white;border:1px solid #dce4ed;border-radius:22px;padding:8px;max-width:312px}#qr svg{width:100%;display:block;shape-rendering:crispEdges}
.timer{display:inline-flex;align-items:center;gap:8px;background:var(--soft);border-radius:30px;padding:6px 14px;color:var(--teal);margin-top:17px;font:600 14px/1.5 "Segoe UI",sans-serif;font-variant-numeric:tabular-nums}.timer:before{content:"";width:7px;height:7px;background:currentColor;border-radius:50%}
footer{margin:18px 2px;flex-wrap:wrap}#feedback{color:var(--teal)}#link{width:100%;margin-top:10px;padding:10px}#expired{border:1px dashed var(--line);border-radius:22px;padding:60px 22px}#expired p{margin:12px 0 0}
@media(max-width:780px){section{grid-template-columns:minmax(0,1fr);gap:20px;padding:24px}body{padding:16px}aside{grid-row:1}main{max-width:468px}header{margin:6px 0 16px}p{margin-bottom:16px}#qr{max-width:260px}}
@media(prefers-color-scheme:dark){:root{--bg:#10181f;--card:#19242d;--ink:#eff7ff;--hint:#adc0d1;--line:#344551;--teal:#86ecd4;--soft:#133c35}}
</style></head><body><main>
<header><b>${mark}远程vibe</b><button id="lang">${say("English", "中文")}</button></header>
<section><article>
<div class="pc"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="3" rx="2" width="20" height="14"/><path d="M12 17v4M7 21h10"/></svg>${escape(result.deviceName || "Codex Desktop")}</div>
<h1>${say("扫码连接这台电脑", "Pair your phone")}</h1>
<p>${say("在手机上打开「远程vibe」，点「扫码连接」。核对地址并确认后，就能继续这台电脑上的 Codex 会话。", "Open 远程vibe on Android, tap Scan QR code and confirm the address to continue Codex conversations on this PC.")}</p>
<div id="manual" class="manual">
<small>${say("手动连接 · 入口地址", "Manual entry · Gateway")}</small>
<code id="gateway">${escape(result.endpoint)}</code>
<div class="row"><strong id="code">${result.code.slice(0, 4)} ${result.code.slice(4)}</strong>${copy("link", "复制配对链接", "Copy pairing link")}</div>
<input id="link" hidden readonly aria-label="Pairing link" value="${escape(link)}">
</div></article>
<aside><div id="qr" role="img" aria-label="Pairing QR">${pairingQR(link)}</div>
<div id="countdown" class="timer">${say("一次有效", "One use")} · <time id="time"></time></div>
<div id="expired" hidden><b>${say("配对码已过期", "Code expired")}</b><p>${say("在电脑的「远程vibe」中点「配对手机」，生成新的二维码。", "Select 配对手机 in 远程vibe on your PC to get a new code.")}</p></div></aside></section>
<footer><span>${say("配对码仅供本人使用，重新生成后旧码失效。", "Keep the code private. Generating a new code replaces this one.")}</span><span role="status" id="feedback"></span></footer>
<script>
const el=id=>document.getElementById(id),lang=document.documentElement;
el("lang").onclick=()=>{lang.lang=lang.lang==="en"?"zh":"en";el("feedback").textContent=""};
const remaining=()=>Math.ceil((${result.expiresAt}-Date.now())/1000);
function tick(){
 const s=remaining();
 if(s<=0){for(const id of ["qr","countdown","manual"])el(id)?.remove(); el("expired").hidden=false; el("feedback").textContent="";clearInterval(timer);return}
 el("time").textContent=String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
}
const timer=setInterval(tick,1000);tick();
document.querySelector('[data-copy]')?.addEventListener('click',async()=>{
 const field=el("link");if(!field||remaining()<=0)return tick();
 try{await navigator.clipboard.writeText(field.value);el("feedback").textContent=lang.lang==="zh"?"配对链接已复制":"Link copied"}
 catch{field.hidden=false;field.select();el("feedback").textContent=lang.lang==="zh"?"按 Ctrl+C 复制链接":"Press Ctrl+C to copy"}
});
</script></main></body></html>`;
}
