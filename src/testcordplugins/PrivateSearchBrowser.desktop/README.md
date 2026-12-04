# PrivateSearchBrowser

Desktop port of `TrashCord__TrashCord/src/userplugins/PrivateSearchEngine.desktop` from the supplied daily1 snapshot. The original GPL header and author credit are preserved.

Click the header search icon to open Qwant, Searloc, Araa, Degoog, or Heexy. Right-click the icon for BrowserLeaks. Optional Toolbox actions expose both launchers. The window menu and its right-click menu provide Back, Forward, Home, Reload, Stop, BrowserLeaks, and Close. Keyboard shortcuts work inside the window, including on platforms without a per-window menu bar.

Each new window gets a random, non-persistent Electron partition, separate from Discord and SideBrowser. Only the owning Discord main frame may invoke the native methods. Accepted pop-up links load in the same window; no child windows or external protocol handlers are launched. Navigation is HTTPS-only; local data/blob resources are allowed, but not as top-level destinations. Permissions, device access, downloads, dialogs, HTTP authentication prompts, Node integration, webviews, and insecure content are disabled. Closing the window, disabling the plugin, or closing/reloading its owning Discord renderer destroys the browser and requests connection, storage, cache, and HTTP-auth cleanup. Cleanup failures are logged.

Optional hardening sends DNT/GPC, removes referrers and cross-host cookies, and sets a per-webContents non-proxied WebRTC UDP restriction. The bundled host blocklist is not a complete ad blocker. This is not an anonymizing browser: IP addresses, fingerprints, DNS activity, and server-side records are not hidden. Sites requiring permissions, downloads, insecure resources, pop-ups, or cross-host cookies may not work.

The upstream extension downloader/unpacked-extension loader, global DNS/Chromium switches, and broken fingerprint-spoofing modes are deliberately not exposed or accepted by IPC. No remote code or new npm dependencies are installed. The five supplied engine destinations are retained; their availability has not been checked in a live browser.

Run the isolated mock/assert check from the repository root:

```sh
node src/userplugins/PrivateSearchBrowser.desktop/selfcheck.cjs
```

It executes the actual native module and renderer actions with mocked Electron/Discord APIs; it is not a live Electron/client test. No build or client restart is performed.

## Duplicate check

All five plugin roots were inventoried. Searches covered private search/browser/window terms, engine names, ephemeral/incognito partition terms, search context/command actions, and BrowserWindow/WebContentsView/openExternal. Merged wrappers and settings forwarding were inspected.

* `src/userplugins/SideBrowser/index.tsx:81-107,279-296,314-343` intercepts clicked chat links and renders an embedded side panel. `SideBrowser/native.ts:38-73,226-254` isolates its WebContentsView but does not provide a separate search window.
* `src/plugins/replaceGoogleSearch/index.tsx:14-26,56-58,110-134` opens selected-text searches in the normal external destination.
* `src/testcordplugins/SearchUtility/index.tsx:1072-1125,1472-1505` supplies selected-text external searches and search-link commands, not a temporary browser.
* `src/equicordplugins/googleThat/index.tsx:75-99` returns search links. `fullSearchContext`, `betterSearch`, `searchFix`, and `serverSearch` concern Discord message/server search.
* `src/utils/mergedPlugins.tsx` and `src/utils/mergedPluginSettings.ts` plus wrapper call sites contain no hidden private-search browser implementation.

Decision: ADD, not a duplicate of SideBrowser or the external-search utilities.
