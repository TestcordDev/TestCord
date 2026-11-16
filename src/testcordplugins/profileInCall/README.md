# ProfileInCall

Keeps Discord's DM user-profile sidebar usable during private calls and activities.

Discord disables the header "Show User Profile" button and skips the profile section in
`Channel.renderSidebar` as soon as the call/activity panel is shown. This plugin drops both
guards, so the sidebar opens next to the call/activity panel exactly like it does outside a call.

Only affects private channels (DMs and group DMs). Server voice channels are untouched.
