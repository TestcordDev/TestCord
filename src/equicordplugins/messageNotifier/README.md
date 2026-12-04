# MessageNotifier

Selected-user message toasts and optional ordered VIP notification rules in the same plugin.

Use **Rules and profiles** in the plugin settings. Add a delivery profile, add rules, then **Save rules and profiles**. Invalid JSON or field values show an error and are not saved. Advanced JSON import also supports repairing old settings. The existing **Users** setting stays intact as the final fallback with the safe built-in toast profile.

- First matching enabled rule wins, even when its profile is gated or cooling down. A later rule is not a fallback around that decision.
- Condition groups default to ALL; select ANY for OR. Values within a group use OR. Keywords support ANY/ALL and optional case sensitivity.
- User, channel, category (including thread ancestry), guild, author role, mentioned role, channel kind, mention type and keyword groups are available. **Author role IDs** read the author's member roles, not the message's mentioned roles.
- Profiles independently request a native desktop notification, an in-client toast and/or built-in/HTTPS sound. Sound URLs obey the existing CSP. No new permissions or client settings are requested or changed.
- DND, streamer mode, muted channels/categories/guilds/DMs, No Messages and the selected channel are skipped unless that profile explicitly opts in. Blocked users and inaccessible channels are always skipped. Streamer overrides show generic text without identifying details or message content.
- Native delivery needs already-granted browser permission; OS notification suppression still applies. Native API failure does not silently enable another delivery mode. Toast success means API submission, not proof it was displayed; sound success means its completion callback, not proof it was audible.
- Duplicate message attempts expire after 60 seconds. A successful delivery consumes the configured cooldown (up to one hour), shared by channel, rule, author or profile. All-failed attempts are still deduplicated, but do not spend cooldown. Each cache is capped at 1000 entries. Native/audio resources are bounded and cleared on stop, logout or account change; sound is capped at 30 seconds. In-client toasts use the existing five-second lifetime and stale jump actions are disabled.

Offline real-source checks (no Discord, network, notifications or settings mutation):

```sh
node --test src/equicordplugins/messageNotifier/recovery.test.cjs
```

`VIP_TEST_MUTATION=roles` intentionally substitutes role mentions for author roles in memory; the same suite must fail those assertions. It never modifies production files.
