# ServerDiff: Time Machine for Servers

ServerDiff tracks structural changes across your Discord servers, compares snapshots, attributes changes via the audit log, and lets you revert unwanted updates.

## Features
- **Snapshots** of each server's structure: channels (including hidden ones), categories, roles and permissions, channel permission overwrites, scheduled events, emojis, stickers, and server settings. Snapshots are saved only when something changes.
- **Diffs** between snapshots: created, deleted, and updated items, per-bit permission diffs (before -> after), and role/channel order changes.
- **Live monitoring**: checks a server a few seconds after a change event, plus a fallback periodic timer and a startup check ("while you were away").
- **Audit log attribution**: identifies who made each change when you have the View Audit Log permission.
- **Rollback**: revert a single change, a permission group, or an entire batch (recreates deleted channels, roles, and events, and restores permissions and properties).
- **Watchlist** (★): selected roles or channels always trigger a critical alert, even on muted servers.
- **Notifications**: severity-scaled alert sounds, persistent banners, optional Discord toasts, and configurable severity thresholds.
- **Header bar button** with an unread badge, a right-click quick menu, and a ServerDiff submenu in the server context menu.
- **Tabs**: Feed (filters and search), Compare (change list and before/after tree), Servers (per-server settings), Stats, and Data (JSON/Markdown export, import, and cleanup).
- **Multi-window coordination**: when multiple windows use the same account, only one window runs automatic scans (via leader election) while the others stay synced.
- **Rate-limit retries** and protection against false mass-deletion diffs when client state is only partially loaded.
