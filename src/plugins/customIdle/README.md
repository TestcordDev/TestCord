# CustomIdle

Lets you change the time until your status gets automatically set to idle. You can also prevent idling altogether.

![Plugin Configuration](https://github.com/Vendicated/Vencord/assets/45801973/4e5259b2-18e0-42e5-b69f-efc672ce1e0b)

## Optional Linux Wayland system detection

`enableDetection` is off by default. Existing `idleTimeout` (10 minutes), zero-to-disable and `remainInIdle` behavior stay unchanged while it is off or the monitor is unavailable. No binary is downloaded, installed, chmodded or automatically updated.

Install a trusted local [wayafknext-monitor](https://github.com/MuffinTastic/wayafknext-monitor) yourself. `monitorPath` accepts an absolute executable path, not a command or arguments. Empty checks only `/usr/bin/wayafknext-monitor`, `/usr/local/bin/wayafknext-monitor`, then `~/.local/bin/wayafknext-monitor`; it never searches `PATH` or connects to an existing external socket. The binary must be owned by you or root, executable, and not group/world writable or set-ID. An empty `monitorSha256` requires the upstream v0.3.1 SHA256 pinned in the staged WayAFKNext source. For a separately audited local build, explicitly enter its trusted SHA256. A hash checks identity against the chosen digest; it does not audit a custom executable for you.

Enable detection after configuring the monitor. The helper launches it with an empty argument array and a private temporary Unix socket via `WAYAFKNEXT_SOCKET_PATH`. Only a matching `WatchStarted` acknowledgement enables the system source and suppresses Discord's original IDLE/AFK dispatches. The monitor uses `ext-idle-notify-v1` or GNOME Mutter's IdleMonitor. Missing compositor support, executable verification failure, protocol failure or process death shows a notice and leaves/restores the usual Discord source. Neither Electron's idle timer nor a generic D-Bus command is assumed to support a Wayland compositor.

- `idleTimeout` controls presence. Zero disables automatic presence idle. The monitor protocol uses whole minutes, so fractional existing values round up only in system mode.
- `pushNotificationsTimeout` controls AFK/mobile-push independently. Zero follows `idleTimeout`; both zero disables timed push.
- `alwaysSendPushNotifications` holds AFK true only while a verified watch is active, including after reconnect. This requests push eligibility, not guaranteed delivery from Discord.
- Resuming activity still honors `remainInIdle`. The existing Exit idle notice and manual Online selection work. Duplicate idle events cannot undo a manual exit until another system activity cycle.

Turning detection off, stopping the plugin, renderer destruction/navigation/crash or a 15-second renderer heartbeat expiry stops only this helper's own monitor and removes its private socket directory. AFK is restored only if its current value still matches what this plugin last applied. Presence is not forcibly cleared when `remainInIdle` is enabled.

## Source regression check

`node --test src/plugins/customIdle/monitor.test.mjs`

This executes the actual renderer/native TypeScript with stubbed Discord stores and a SHA256-verified, locally generated fake monitor over real Unix sockets. It does not launch a Discord client or prove the live compositor, current Discord patch anchors or mobile notification delivery work.
