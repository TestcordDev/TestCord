/*
 * everytwo
 * Ported from TrashCord src/userplugins/everytwo
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * ToS RISK: mass-mentions every non-bot member of the current server. Discord
 * may flag the account as spam — enabled off by default. Chunked sends are
 * spaced by a second instead of the upstream back-to-back loop.
 */

import { ApplicationCommandInputType, ApplicationCommandOptionType, sendBotMessage } from "@api/Commands";
import { definePluginSettings } from "@api/Settings";
import { sendMessage } from "@utils/discord";
import definePlugin, { OptionType } from "@utils/types";
import type { GuildMember } from "@vencord/discord-types";
import { ChannelStore, GuildMemberStore, SelectedChannelStore, SelectedGuildStore, UserStore } from "@webpack/common";

const settings = definePluginSettings({
    chunkSize: {
        type: OptionType.NUMBER,
        description: "Members per message when the per-message option is omitted (0 = one message)",
        default: 0
    }
});

export default definePlugin({
    name: "everytwo",
    description: "Adds an @everytwo mention and /everytwo command that pings every human member. Your account may be flagged as spam.",
    authors: [{ name: "Death", id: 1003477997728313405n }],
    tags: ["Fun", "Chat"],
    enabledByDefault: false,
    settings,

    patches: [
        {
            find: ".LAUNCHABLE_APPLICATIONS;",
            replacement: [
                {
                    match: /&(\i)\(\)\((\i),\i\(\)\.test\)&&(\i)\.push\(\i\(\)\)/g,
                    replace: "$&,$1()($2,/everytwo/.test)&&$3.push({text:'@everytwo',description:'mention everyone the funny way?'})"
                }
            ],
        },
        {
            find: "MENTION_HERE:",
            replacement: {
                match: /(LAUNCHABLE_APPLICATIONS)/,
                replace: "MENTION_HERE: ()=>({test: 'everytwo',text: '@everytwo',description: 'mention everyone the funny way?'}),$1"
            }
        },
        {
            find: "inQuote:",
            replacement: {
                match: /\|Clyde/,
                replace: "$&|everytwo"
            }
        }
    ],

    commands: [
        {
            name: "everytwo",
            description: "ping everyone with different messages",
            inputType: ApplicationCommandInputType.BUILT_IN,
            options: [
                {
                    name: "per-message",
                    description: "# per message",
                    type: ApplicationCommandOptionType.NUMBER,
                    required: false
                }
            ],
            execute: async (args, ctx) => {
                const guildId = SelectedGuildStore.getGuildId();
                if (!ctx.guild || guildId == null) {
                    const dm = ChannelStore.getChannel(SelectedChannelStore.getChannelId());
                    const mentions = (dm?.recipients ?? []).map(u => `<@${u}>`).join(" ");
                    if (!mentions) return sendBotMessage(ctx.channel.id, { content: "Make sure that you are in a server." });
                    return sendMessage(ctx.channel.id, { content: mentions });
                }

                const members: GuildMember[] = GuildMemberStore.getMembers(guildId).filter(m => UserStore.getUser(m.userId)?.bot === false);
                if (!members.length) return;

                const raw = Number(args[0]?.value) || settings.store.chunkSize;
                const size = raw > 0 ? Math.max(1, Math.floor(raw)) : members.length;
                const chunks: GuildMember[][] = [];
                for (let i = 0; i < members.length; i += size) chunks.push(members.slice(i, i + size));

                for (let i = 0; i < chunks.length; i++) {
                    if (i) await new Promise(r => setTimeout(r, 1000));
                    await sendMessage(ctx.channel.id, { content: chunks[i].map(m => `<@${m.userId}>`).join("") });
                }
            }
        }
    ]
});
