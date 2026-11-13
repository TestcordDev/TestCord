# CustomStreamPreviewPlus

CustomStreamPreview + the preview tools of StreamEnhancer, as one userplugin for Testcord.

## Install

1. Copy this folder to `src/userplugins/customStreamPreviewPlus/`.
2. Rebuild the client.
3. Enable **CustomStreamPreviewPlus** and **disable the original CustomStreamPreview** (both would upload previews; the plugin shows a warning if both are on).
4. Reload the client once (Ctrl+R): the plugin carries one small patch (see "Why the preview stopped alternating"), and patches are applied at startup.

## Usage

| Action on the panel button | What happens |
| --- | --- |
| Left click | The original "Custom Stream Preview" dialog: choose an image, it is saved and sent. Unchanged. |
| Right click | The StreamEnhancer preview menu (below). Also available as the **Preview settings…** button in the left-click dialog. |

The button is shown only while you stream, like the original. Turn on *Always show panel button* in the plugin settings to configure things before you go live.

### Right-click menu

- **Send**: sends the preview again right now (respecting Discord's rate limit; starts sending if it was stopped). In real-frame mode (below) it asks Discord's own uploader for a fresh frame.
- **Use my custom image**: on by default. Off = your custom image is *not* set; your real stream frame stays as the preview.
- **Maximum quality**: see below.
- **Keep my preview (block Discord's own frame upload)**: see "Why the preview stopped alternating". On by default.
- **Enhanced pipeline**: master switch. Off = the original plugin's behaviour exactly (454×256, 10 % JPEG, first upload after the 70 s rate-limit buffer, then every 5 min).
- **Stop sending preview**
- **Choose image file…** / **Use image URL…** / clear file / clear URL (file beats URL)
- **Flip horizontally / vertically**
- **Fit mode**: crop to fill (original), stretch, or fit inside with black bars
- **Upload resolution**: 1920×1080 … 454×256 (any custom value via the plugin settings page)
- **JPEG quality**: 10-100 %; the result is always kept under 200 KB (quality drops first, then the frame shrinks 15 % per step)
- **Boost contrast & saturation** + strength
- **Refresh interval** (30 s, 5 min) and **Retry interval** (3 s, 2 min)
- **Stretch stream thumbnails** (viewer side CSS, same rule as StreamEnhancer)
- **Reset preview tools to defaults**, **Open plugin settings…**

All the same options are on the plugin settings page, including free-form numbers (values are clamped on read).

## How it stays safe

- The original conversion still runs whenever you pick an image and is saved under the **same DataStore key** as the original plugin (`CustomStreamPreview_image`). An image you already saved there keeps working with no re-pick, and switching back to the original plugin loses nothing.
- The full-size image is additionally kept (`CustomStreamPreviewPlus_sourceImage`, up to 25 MB) so it can be re-rendered with different settings. If it can't be kept, only the original format is used.
- Whenever the enhanced pipeline is off, has no source, or fails to render/decode, exactly the original-format image is sent.
- If Discord rejects an enhanced upload (HTTP 400/413/415/422) the original-format image is sent immediately and the rest of that stream stays on the original format until you change a setting.
- HTTP 429 is honoured via `retry_after`; other failures retry after the retry interval. One upload at a time; a hung request can't block later ones; stopping the plugin or the stream cancels everything.

## Maximum quality, and "keep my real frame"

Two switches (right-click menu and plugin settings), independent of each other:

| Use my custom image | Maximum quality | Result |
| --- | --- | --- |
| on | off | Your custom image with the resolution / JPEG quality / filter you set (default). |
| on | **on** | Your custom image at the best quality that fits Discord's 200 KB preview limit. |
| **off** | **on** | **Real-frame mode:** no custom image is set; Discord keeps uploading real frames of your stream, but a bigger frame (up to 1920×1080) is captured and encoded at maximum quality. |
| off | off | The plugin does nothing to the preview. |

How "maximum quality" is chosen: the largest frame (never upscaled, at most 2560 px wide) that can be saved at ≥ 85 % JPEG quality inside the 200 KB limit; then the quality is raised as far as the remaining room allows (up to 100 %). A small or simple image therefore ends up at 100 %; a detailed 4K photo ends up around 1400 px wide at ~90 %. Resolution / JPEG quality options are ignored while it is on. The 200 KB limit itself is not exceeded: it is the cap StreamEnhancer uses, and Discord rejects larger previews.

Real-frame mode uses StreamEnhancer's capture-size patches for Discord's own uploader. They only change anything in real-frame mode: in every other case they hand Discord back its own numbers (512×288 capture, 1 min / 5 min timers). Check it in the console: `Real stream frame uploaded at maximum quality (…)` appears whenever Discord uploads a frame. In this mode Discord's refresh/retry timers follow the *Refresh interval* / *Retry interval* settings (default 60 s / 15 s), and **Send** triggers Discord's own capture-and-upload.

Reload the client (Ctrl+R) once after updating the plugin so the patches attach.

## Why the preview stopped alternating

Discord's own client uploads a real frame of your stream as the preview every few minutes. The original plugin only re-sent the custom image on its own timer, so the two kept overwriting each other and roughly half of the previews during a stream were real frames.

This plugin patches that one line of Discord's uploader (the same patch point StreamEnhancer uses): while the plugin is sending a preview, Discord's own upload posts **the same custom image** instead of a real frame. When the plugin is not sending (stopped, no stream, setting switched off) Discord's behaviour is untouched, and any error inside the hook falls back to Discord's own frame.

How to check it works: while streaming, the console (Ctrl+Shift+I) should print `Discord's own preview upload replaced with the custom preview.` every few minutes. If it never does, the patch did not attach: reload the client, make sure StreamEnhancer is not enabled (it patches the same line and whichever loads first wins), and check the console for a "Patch by CustomStreamPreviewPlus had no effect" warning.

## Right-click menu: how it is wired

The menu is opened from three places so a change in Discord's button component can't silently kill it: the button's own `onContextMenu`, the wrapper around it, and a native listener that opens it if neither of those did. A click is handled once. If the full menu ever fails to render, a simple flat menu (checkboxes and "click to cycle" entries) is shown instead, and the reason is logged to the console.

## If the client does not start

Everything this plugin reads from Discord's lazily-loaded modules (`React`, `Menu`, `Button`, …) is only touched inside functions, never while the file is being loaded: a top-level `class … extends React.Component` or `Menu.MenuRadioItem` would throw while the client bundle is evaluated and take the whole injection down. If the client ever fails to start after a rebuild, remove `src/userplugins/customStreamPreviewPlus/`, rebuild, and report the first error in the console.

## Deliberately not ported

StreamEnhancer also patches Discord's own preview uploader and the stream tile renderer (minified-module regex patches). Those are the fragile part, so they are left out: this plugin only talks to the preview REST endpoint, like the original. Consequences:

- The *own* stream tile in your client isn't re-skinned locally; viewers get the uploaded preview.
- StreamEnhancer's upload *filter* patch (contrast on Discord's own frame) is not used; the filter option applies to your custom image only.
- StreamEnhancer's `Preview scale / saturation / contrast` sliders are not used anywhere in its code (they only exist as settings), so they are not ported. Its upload filter is also only applied to Discord's native frame there, never to a custom image; here it is applied to your image.

## Credits

Original CustomStreamPreview by Testcord. Preview pipeline logic ported from StreamEnhancer by omaw and DavidHiFi. GPL-3.0-or-later.
