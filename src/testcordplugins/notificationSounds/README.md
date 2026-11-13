# NotificationSounds

Originally by [visiuun](https://github.com/visiuun/discord-plugins/tree/c6abad6bf7356816a68051446305f3c150ddc07c/notificationSounds), copyright 2026 visiuun, licensed under GPL-3.0-or-later. Adapted for Testcord. The original author credits DevilBro's BetterDiscord NotificationSounds plugin for the idea and default category sounds, with no code taken from it.

Configure separate sounds for DMs, group DMs, direct mentions, reply mentions, role mentions, everyone/here mentions, threads, current-channel messages, and other server messages. Other Discord sounds can also be overridden. Upload local audio up to 4 MB, adjust volume, or silence configured sounds while invisible or streaming.

Discord's notification logic decides whether to play a sound. This plugin only processes sounds Discord actually creates; it does not bypass mutes or Do Not Disturb. Category matching is scoped to the current message dispatch so a silent message cannot change an unrelated later sound. Deferred sounds without a matching dispatch keep the normal per-sound behavior.

Seasonal event sounds follow their base sound override unless an exact seasonal override is configured. Do not enable another notification sound replacement plugin at the same time, as audio processors can override each other.
