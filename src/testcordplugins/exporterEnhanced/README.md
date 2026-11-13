# ExporterEnhanced

Drop this folder into `src/testcordplugins/exporterEnhanced/` (next to the old `exporter`; disable or delete the old one).
Plugin id: `ExporterEnhanced`. No new dependencies (`fflate` is already used by the old plugin).

Layout: `index.tsx` (plugin, buttons, context menus) · `settings.ts` · `job.ts` (background export store) ·
`engine.ts` (pipeline) · `fetcher.ts` (REST paging, normalisation) · `assets.ts` (media + zip) ·
`filters.ts` · `markdown.ts` · `formats/*` · `ui/*` · `styles.css`.

## Saving
The destination is chosen when you press **Export** (browsers only allow file/folder pickers right after a click),
or taken from a remembered folder. Modes: ask each time / fixed folder × automatic / ZIP / unpacked folder.
After a run, "Save a copy elsewhere…" writes the finished export again without re-downloading.

## Why `native.ts`
Discord's desktop renderer lets the File System Access picker open but forbids writing
(`createWritable` → NotAllowedError). `native.ts` runs in Electron's main process, shows the real
"Save as" / "Choose folder" dialogs and writes the files, so saving always works. **It needs a rebuild
(`pnpm build`) and a full client restart** to be picked up. Without it the plugin falls back to
Discord's `saveWithDialog` / a browser download and says so.
