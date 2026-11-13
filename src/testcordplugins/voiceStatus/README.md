# VoiceStatus

Manage Discord voice channel statuses in Testcord with status pinning, automatic clearing, and a timed rotation queue.

## Features
1. 📌 **Pin Status**: Locks the current or custom status permanently. If anyone changes it, the plugin restores it right away. Scope can be set to a specific channel or all voice channels you join.
2. 🧹 **Keep Empty**: Clears any status immediately so nobody can set one, using the same channel or global scope.
3. 🔁 **Status Queue**: Rotates through a list of statuses in order, each with its own duration (10 seconds minimum), either looping or running once. Active in whichever voice channel you are currently in, while skipping channels guarded by a pin or Keep Empty rule.

## Interface
- **Header bar button**: Left-click opens the quick menu (pin, keep empty, queue, and global toggles), and right-click opens the full panel. A badge on the button shows the current mode (📌, 🧹, or 🔁).
- **Panel**: Shows the active channel and its current status alongside cards for each feature.
- **Channel context menu**: Right-click any server voice channel for quick pin, keep empty, and panel actions.

## Behavior Details
- Channel-specific pins remain guarded even when you are not in the channel (configurable in settings) and are verified on client startup.
- Global rules ("All my voice channels") apply while you are connected to a voice channel.
- **Status war protection**: More than 8 restores within a minute pauses protection on that channel for 30 seconds.
- **Multi-window coordination**: When multiple windows are open on the same account, a single leader window handles status writes.
- **Rate limits**: When rate limited by Discord, writes are retried silently.
- Updating statuses uses `PUT /channels/{id}/voice-status` and listens to `VOICE_CHANNEL_STATUS_UPDATE` events. Requires the **Set Voice Channel Status** permission.
