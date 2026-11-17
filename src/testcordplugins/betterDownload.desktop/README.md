# BetterDownload

Originally by [visiuun](https://github.com/visiuun/discord-plugins/tree/c6abad6bf7356816a68051446305f3c150ddc07c/betterDownload.desktop), licensed under GPL-3.0-or-later. Adapted for Testcord.

Downloads attachments, embed media, emojis, stickers, profile images, server images, and media from messages already loaded in a channel. It does not fetch channel history.

Downloads go to the system Downloads folder or a folder approved through Browse. Custom folders must be approved again after restarting Discord. Downloads are limited to Discord media hosts, 1000 files per batch, and 500 MB per file. Existing files are not overwritten.

Filename templates support `{filename}`, `{name}`, `{ext}`, `{username}`, `{displayname}`, `{userid}`, `{server}`, `{channel}`, `{messageid}`, `{date}`, `{time}`, and `{index}`. Template slashes create subfolders; slashes in names do not.

The download hotkey works while the message download button is focused. Unlike the original plugin, this port does not inspect hovered DOM elements or create its own notification overlay. Use Download This or Download Image to save an individual image.
