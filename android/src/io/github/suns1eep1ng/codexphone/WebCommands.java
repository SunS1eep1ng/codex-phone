package io.github.suns1eep1ng.codexphone;

/** WebView commands run only in an authenticated Codex document. No native object is exported. */
final class WebCommands {
  private WebCommands() {}

  // WebView can navigate between the native URL check and evaluateJavascript.
  // gatewayJson and cssJson must be JSON-quoted strings. The JS is an APK asset.
  private static String guard(String gatewayJson) {
    return "if(location.protocol!=='https:' || location.origin!==new URL("
        + gatewayJson
        + ").origin || location.pathname!=='/' || !document.getElementById('app')) return null;\n";
  }

  static String install(String gatewayJson, String cssJson, String mobileJs) {
    return "(()=>{"
        + guard(gatewayJson)
        // A cached #codex-phone-mobile link can contain only the original mobile stylesheet.
        + "const styleId='codex-phone-android-mobile';"
        + "const version=parseInt(getComputedStyle(document.documentElement)"
        + ".getPropertyValue('--cp-activity-version'),10);"
        + "if(!(version>=1)&&!document.getElementById(styleId)){"
        + "const style=document.createElement('style');style.id=styleId;style.textContent="
        + cssJson
        + ";document.head.append(style);}"
        // Legacy mobile.js uses a boolean singleton. Keep it intact. The independent
        // activity IIFE can initialize even if that old singleton already exists.
        + "if(!window.codexPhoneMobile || !window.codexPhonePictures || !window.codexPhoneReminder"
        + " || !window.codexPhoneModels || typeof"
        + " window.codexPhoneActivity?.back!=='function'||(document.querySelector('meta[name=codex-phone-interactions]')&&(!window.codexPhoneInbox||!window.codexPhoneLive))){\n"
        + mobileJs
        + "\n}\nreturn window.codexPhoneMenu?.()===true;})()";
  }

  static String pictures(String gatewayJson) {
    return "(()=>{" + guard(gatewayJson) + "return window.codexPhonePictures?.open?.()===true})()";
  }

  // Keep the notification target out of the URL, WebView history and saved route.
  static String reminder(String gatewayJson, String deviceJson, String tokenJson) {
    return "(()=>{"
        + guard(gatewayJson)
        + "return window.codexPhoneReminder?.("
        + deviceJson
        + ","
        + tokenJson
        + ")===true})()";
  }

  static String back(String gatewayJson) {
    return "(()=>{"
        + guard(gatewayJson)
        + "if(window.codexPhoneInbox?.back?.()===true)return 'handled';"
        + "if(window.codexPhoneModels?.back?.()===true)return 'handled';"
        + "if(window.codexPhonePictures?.back?.()===true)return 'handled';"
        + "if(window.codexPhoneActivity?.back?.()===true)return 'handled';"
        + "const preview=document.querySelector('.diff-viewer-mobile-sheet-backdrop')"
        + "||document.querySelector('.diff-viewer-close,.image-modal-content .image-modal-close');"
        + "if(preview){preview.click();return 'handled';}"
        + "const drawer=document.querySelector('.mobile-drawer-backdrop');"
        + "if(drawer){drawer.click();return 'handled';}"
        // Vue clears the file picker after creating attachment previews.
        + "const"
        + " draft=window.codexPhoneInbox?.hasDraft?.()||document.querySelector('.thread-composer-attachment,.thread-composer-file-chip,"
        + ".thread-composer-folder-chip,.thread-composer-skill-chip')"
        + "||Array.from(document.querySelectorAll('textarea')).some(n=>n.value.length)"
        + "||Array.from(document.querySelectorAll('[contenteditable]:not([contenteditable=false])'))"
        + ".some(n=>n.textContent.trim())"
        + "||Array.from(document.querySelectorAll('input[type=file]')).some(n=>n.files?.length);return"
        + " draft?'draft':'navigate';})()";
  }
}
