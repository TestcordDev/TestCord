/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2022 Vendicated and contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

import { getErrorBoundary } from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
import { Channel, Message } from "@vencord/discord-types";
import { React } from "@webpack/common";
import { JSX } from "react";

export interface MessageDecorationProps {
    author: {
        /**
         * Will be username if the user has no nickname
         */
        nick: string;
        iconRoleId: string;
        guildMemberAvatar: string;
        colorRoleName: string;
        colorString: string;
    };
    channel: Channel;
    compact: boolean;
    decorations: {
        /**
         * Element for the [BOT] tag if there is one
         */
        0: JSX.Element | null;
        /**
         * Other decorations (including ones added with this api)
         */
        1: JSX.Element[];
    };
    message: Message;
    [key: string]: any;
}
export type MessageDecorationFactory = (props: MessageDecorationProps) => JSX.Element | null;
export type MessageDecorationPredicate = (props: MessageDecorationProps) => boolean;

interface DecorationEntry {
    key: string;
    render: MessageDecorationFactory;
    errorMessage: string;
    shouldRender?: MessageDecorationPredicate;
}

const logger = new Logger("MessageDecorations");

export const decorationsFactories = new Map<string, MessageDecorationFactory>();
const decorationPredicates = new Map<string, MessageDecorationPredicate>();

let decorationEntries: DecorationEntry[] = [];
let decorationVersion = 0;

function rebuildDecorationEntries() {
    const next: DecorationEntry[] = [];
    for (const [key, render] of decorationsFactories) {
        next.push({
            key,
            render,
            errorMessage: `Failed to render ${key} Message Decoration`,
            shouldRender: decorationPredicates.get(key)
        });
    }
    decorationEntries = next;
    decorationVersion++;
}

export function addMessageDecoration(
    identifier: string,
    decoration: MessageDecorationFactory,
    shouldRender?: MessageDecorationPredicate
) {
    decorationsFactories.set(identifier, decoration);
    if (shouldRender) decorationPredicates.set(identifier, shouldRender);
    else decorationPredicates.delete(identifier);
    rebuildDecorationEntries();
}

export function removeMessageDecoration(identifier: string) {
    const removed = decorationsFactories.delete(identifier);
    decorationPredicates.delete(identifier);
    if (removed) rebuildDecorationEntries();
}

interface MemoizedDecorationsProps {
    decorationProps: MessageDecorationProps;
    version: number;
}

function MessageDecorationsList({ decorationProps }: MemoizedDecorationsProps): JSX.Element | null {
    const len = decorationEntries.length;
    if (len === 0) return null;

    const Boundary = getErrorBoundary();
    const decorations: JSX.Element[] = [];

    for (let i = 0; i < len; i++) {
        const entry = decorationEntries[i];
        if (entry.shouldRender) {
            try {
                if (!entry.shouldRender(decorationProps)) continue;
            } catch (e) {
                logger.error(`Failed to evaluate ${entry.key} Message Decoration predicate`, e);
                continue;
            }
        }

        decorations.push(
            React.createElement(
                Boundary,
                { noop: true, message: entry.errorMessage, key: entry.key },
                React.createElement(entry.render, decorationProps)
            )
        );
    }

    if (decorations.length === 0) return null;

    return (
        <div className="vc-message-decorations-wrapper">
            {decorations}
        </div>
    );
}

let MemoizedMessageDecorations: React.MemoExoticComponent<typeof MessageDecorationsList> | null = null;

function areMessageDecorationPropsEqual(prev: MemoizedDecorationsProps, next: MemoizedDecorationsProps): boolean {
    if (prev.version !== next.version) return false;
    const a = prev.decorationProps;
    const b = next.decorationProps;
    return (
        a.message === b.message &&
        a.channel === b.channel &&
        a.author === b.author &&
        a.compact === b.compact &&
        a.showPopout === b.showPopout
    );
}

export function __addDecorationsToMessage(props: MessageDecorationProps): JSX.Element | null {
    if (decorationEntries.length === 0) return null;

    MemoizedMessageDecorations ??= React.memo(MessageDecorationsList, areMessageDecorationPropsEqual);
    return React.createElement(MemoizedMessageDecorations, { decorationProps: props, version: decorationVersion });
}
