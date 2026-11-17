# macOS command-line injection fix

## Failure

On macOS, `pnpm inject` previously downloaded `testaller-macos-arm64-cli` (or the Intel equivalent) and delegated installation to it. The downloaded CLI could show only Custom Location and reject a valid Discord `.app` bundle with `Invalid Discord install!`. Reusing the cached binary repeated the failure.

## Change

`scripts/runInstaller.mjs` now routes macOS install, repair, and uninstall operations to `scripts/macInstaller.mjs`. Windows and Linux retain their downloaded installer path. macOS installer failures return a nonzero exit code.

The macOS implementation:

- Finds Stable, Canary, PTB, and Development app bundles in `/Applications` and `~/Applications`.
- Offers the arrow-key selection menu, installed marker, and Custom Location prompt in interactive terminals, including when only one install is found.
- Supports explicit `--location` and `--branch` arguments for scripted use.
- Packs a two-file ASAR hook in memory with the existing `@electron/asar` dependency and points it to this checkout's `dist/desktop/patcher.js`.
- Rewrites recognized hooks, including previous directory hooks.
- Preserves Discord's original archive as `_app.asar`; uninstall restores it. If both archives appear to contain Discord, the installer stops without changing either, so an updated archive or a modified installation cannot overwrite the backup.
- Stages the new hook beside its destination before changing Discord's archive and restores a newly created backup if installing the staged hook fails.
- Reports the selected install, local build, backup operations, hook write, and completion time.
- Leaves Discord running. Restart Discord manually to load or unload Testcord.

There is no installer download, update check, dependency installation, or build during macOS injection. Run `pnpm build` first. Missing builds and invalid locations produce an error. A missing or invalid original backup cannot be reconstructed by this installer. Archives and hooks whose contents cannot be recognized are left untouched; Discord versions with a different bootstrap layout may require an installer update. When both archives appear to contain Discord, verify which is current and preserve a copy of both before resolving the conflict manually.

## Usage

```sh
pnpm inject
pnpm inject -- --location "/Applications/Discord.app"
pnpm inject -- --branch canary
pnpm repair -- --location "/Applications/Discord.app"
pnpm uninject -- --location "/Applications/Discord.app"
```

Interactive selection uses Up and Down, Enter to confirm, and Escape or Ctrl+C to cancel. Custom paths accept spaces, surrounding quotes, and `~/`.

## Validation

```sh
node --test scripts/macInstaller.test.mjs
node node_modules/eslint/bin/eslint.js scripts/macInstaller.mjs scripts/macInstaller.test.mjs scripts/runInstaller.mjs
```

Tests use temporary app bundles and do not modify an installed Discord. The original MR reported manual macOS terminal checks for arrow navigation, Custom Location, cancellation, and cursor/raw-mode restoration. The subsequent archive-safety changes still need macOS validation, including loading Testcord after a Discord restart.

The change is limited to the injector, its regression tests, and this document. It does not include the Rust GUI manager or changes to pnpm version and dependency policies.
