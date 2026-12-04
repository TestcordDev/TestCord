# FileConverter

Port of TrashCord's `vc-file-converter` by emily7305 and zfrancesck1; original GPL-3.0-or-later source headers are retained.

## Desktop requirements

Install a current system FFmpeg with `libx264`, `libmp3lame` and `libvpx`, available as `ffmpeg` on the desktop client's PATH. No npm dependencies, WASM, CDN scripts or codec downloads are used. Browser clients are unsupported and show a clear error. FFmpeg is not bundled or installed by this plugin.

## Use

- Add a media file to the composer, then click **Convert Media** to replace that queued attachment. Multiple pending files get a picker. The draft type, order, spoiler flag and description are preserved.
- Choose **Convert a File** from the attachment (+) menu to convert a local file and queue it.
- Right-click a message attachment, proxied media embed or forwarded attachment and choose **Convert Media**. Save the result or queue it; auto-queue is optional and does not send the message.

Presets: extract MP3/FLAC/WAV audio; lossless MP4 remux; compressed H.264/AAC MP4 (1080p short-side cap); high-quality MP4; palette-based video-to-GIF; GIF-to-MP4 and GIF-to-VP8 WebM. Compression keeps the original when the output is not smaller unless explicitly overridden. MP4 remux can fail for incompatible codecs; choose re-encode instead.

One native conversion runs at a time. Cancel/closing the active modal or disabling the plugin terminates conversion. Files are processed in private temporary directories and cleaned in `finally`. Input is capped at 500 MiB (or the lower configured limit), output at 512 MiB, execution at ten minutes. Native requests accept preset IDs and bounded options, never arbitrary arguments or filesystem paths. Remote downloads only accept HTTPS Discord CDN/media hosts, reject redirects, and enforce a streamed byte limit. The original is retained if queue replacement fails, with a save-result fallback.

## Check without Discord

From the repo root: `node src/userplugins/FileConverter/selfcheck.cjs`

Uses the repository's installed esbuild only for in-memory test transpilation, system FFmpeg/ffprobe, generated fixtures, and Node assertions. Exercises every preset, input validation, bounded download handling, cancellation and temporary cleanup. This is not a Discord runtime test; the live UI/queue APIs remain untested until the parent orchestrator's normal validation.
