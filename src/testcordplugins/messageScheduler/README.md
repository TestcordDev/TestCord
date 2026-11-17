# Message Scheduler

A Testcord scheduler that keeps one durable queue for one-off and repeating messages.

## Features

- Schedule after a delay (`1h30m`, `2d`, `45s`) or at a clock time (`3:30pm`, `15:45`)
- Repeat the same message with `/sendevery`, optionally with a total send count
- Header-bar control panel with search, server/channel destinations, edit, pause/resume, send now, delete, and clear
- Composer schedule mode with attachment capture
- Faded in-chat previews and local reaction editing
- Durable IndexedDB storage, legacy-queue migration, retry/backoff, nonce reuse, permissions, slowmode, and Discord rate-limit handling

## Commands

### `/schedule`
Schedule one message.

- `message`: message content
- `time`: delay or clock time

### `/sendevery`
Repeat the same message.

- `message`: message content
- `time`: interval (`30s`, `5m`, `1h`)
- `start`: optional first-send delay or clock time; defaults to the interval
- `count`: optional total sends; omit for indefinite repeats

### `/scheduled`
List entries for the current channel.

### `/cancel-scheduled`
Delete an entry by the index shown by `/scheduled`.

### `/pause-scheduled`
Pause or resume an entry by index.

## Settings

- **Check interval**: maximum scheduler sleep between checks
- **Show notifications**: toast after sends and failures
- **Faded previews**: show pending messages in chat

## Persistence

The queue is written to IndexedDB and is not cleared when the plugin is disabled or Discord closes. Messages due while Discord is closed are handled when it opens; missed repeat slots are skipped instead of sent in a burst. An interrupted network send is paused for manual review so a confirmed message is not replayed after a reboot.

## Examples

- `/schedule message: Hello world! time: 30m`
- `/schedule message: Good morning! time: 8:00am`
- `/sendevery message: bump time: 1h`
- `/sendevery message: bump time: 1h count: 5`
