/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { StickerIcon } from "@components/Icons";
import { formatStickerURL } from "@plugins/expressionManager/stickers";
import type { CustomEmoji, Guild } from "@vencord/discord-types";
import { StickerFormatType } from "@vencord/discord-types/enums";
import { EmojiStore, IconUtils, StickersStore, useStateFromStores } from "@webpack/common";

import { CopyText, Section } from "../components";

function EmojiList({ title, emojis }: { title: string; emojis: CustomEmoji[]; }) {
    return (
        <Section title={`${title} (${emojis.length})`}>
            {emojis.length ? (
                <ul className="vc-st-assets">
                    {emojis.map(({ id, name, animated }) => (
                        <li key={id}>
                            <CopyText className="vc-st-asset" label="emoji markup" value={`<${animated ? "a" : ""}:${name}:${id}>`}>
                                <img loading="lazy" width={40} height={40} src={IconUtils.getEmojiURL({ id, animated, size: 64 })} alt="" />
                                <span>:{name}:</span>
                            </CopyText>
                        </li>
                    ))}
                </ul>
            ) : <p className="vc-st-muted">No {title.toLowerCase()}.</p>}
        </Section>
    );
}

export function EmojisTab({ guild }: { guild: Guild; }) {
    const emojis = useStateFromStores([EmojiStore], () => EmojiStore.getGuildEmoji(guild.id), [guild.id]);
    const stickers = useStateFromStores([StickersStore], () => StickersStore.getStickersByGuildId(guild.id), [guild.id]) ?? [];

    return (
        <>
            <EmojiList title="Static emojis" emojis={emojis.filter(emoji => !emoji.animated)} />
            <EmojiList title="Animated emojis" emojis={emojis.filter(emoji => emoji.animated)} />
            <Section title={`Stickers (${stickers.length})`}>
                {stickers.length ? (
                    <ul className="vc-st-assets vc-st-stickers">
                        {stickers.map(sticker => (
                            <li key={sticker.id}>
                                <CopyText className="vc-st-asset" label={`${sticker.name} sticker ID`} value={sticker.id}>
                                    {sticker.format_type === StickerFormatType.LOTTIE ? (
                                        <StickerIcon width={96} height={96} aria-label="Lottie sticker" />
                                    ) : <img loading="lazy" width={96} height={96} src={formatStickerURL(sticker, 160)} alt="" />}
                                    <span>{sticker.name}</span>
                                </CopyText>
                            </li>
                        ))}
                    </ul>
                ) : <p className="vc-st-muted">No stickers.</p>}
            </Section>
        </>
    );
}
