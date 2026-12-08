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
import { Channel, User } from "@vencord/discord-types";
import { React } from "@webpack/common";
import { JSX } from "react";

export type DecoratorProps = {
    type: "guild" | "dm";
    user: User;
    /** only present when this is a DM list item */
    channel: Channel;
    /** only present when this is a guild list item */
    isOwner: boolean;
};

export type MemberListDecoratorFactory = (props: DecoratorProps) => JSX.Element | null;
export type MemberListDecoratorPredicate = (props: DecoratorProps) => boolean;
type OnlyIn = "guilds" | "dms";

interface DecoratorEntry {
    key: string;
    render: MemberListDecoratorFactory;
    errorMessage: string;
    shouldRender?: MemberListDecoratorPredicate;
}

const logger = new Logger("MemberListDecorators");

export const decoratorsFactories = new Map<string, { render: MemberListDecoratorFactory, onlyIn?: OnlyIn; shouldRender?: MemberListDecoratorPredicate; }>();

let guildDecoratorEntries: DecoratorEntry[] = [];
let dmDecoratorEntries: DecoratorEntry[] = [];
let decoratorVersion = 0;

function rebuildDecoratorEntries() {
    const guild: DecoratorEntry[] = [];
    const dm: DecoratorEntry[] = [];

    for (const [key, { render, onlyIn, shouldRender }] of decoratorsFactories) {
        const entry: DecoratorEntry = {
            key,
            render,
            errorMessage: `Failed to render ${key} Member List Decorator`,
            shouldRender
        };
        if (onlyIn !== "dms") guild.push(entry);
        if (onlyIn !== "guilds") dm.push(entry);
    }

    guildDecoratorEntries = guild;
    dmDecoratorEntries = dm;
    decoratorVersion++;
}

export function addMemberListDecorator(
    identifier: string,
    render: MemberListDecoratorFactory,
    onlyIn?: OnlyIn,
    shouldRender?: MemberListDecoratorPredicate
) {
    decoratorsFactories.set(identifier, { render, onlyIn, shouldRender });
    rebuildDecoratorEntries();
}

export function removeMemberListDecorator(identifier: string) {
    if (decoratorsFactories.delete(identifier)) {
        rebuildDecoratorEntries();
    }
}

interface MemoizedDecoratorsProps {
    decoratorProps: DecoratorProps;
    type: "guild" | "dm";
    version: number;
}

function MemberListDecoratorsList({ decoratorProps, type }: MemoizedDecoratorsProps): JSX.Element | null {
    const entries = type === "guild" ? guildDecoratorEntries : dmDecoratorEntries;
    const len = entries.length;
    if (len === 0) return null;

    const Boundary = getErrorBoundary();
    const childProps = decoratorProps.type === type ? decoratorProps : { ...decoratorProps, type };
    const decorators: JSX.Element[] = [];

    for (let i = 0; i < len; i++) {
        const entry = entries[i];
        if (entry.shouldRender) {
            try {
                if (!entry.shouldRender(childProps)) continue;
            } catch (e) {
                logger.error(`Failed to evaluate ${entry.key} Member List Decorator predicate`, e);
                continue;
            }
        }

        decorators.push(
            React.createElement(
                Boundary,
                { noop: true, key: entry.key, message: entry.errorMessage },
                React.createElement(entry.render, childProps)
            )
        );
    }

    if (decorators.length === 0) return null;

    return (
        <div className="vc-member-list-decorators-wrapper">
            {decorators}
        </div>
    );
}

let MemoizedMemberListDecorators: React.MemoExoticComponent<typeof MemberListDecoratorsList> | null = null;

function areMemberListDecoratorPropsEqual(prev: MemoizedDecoratorsProps, next: MemoizedDecoratorsProps): boolean {
    if (prev.version !== next.version || prev.type !== next.type) return false;
    const a = prev.decoratorProps;
    const b = next.decoratorProps;
    return (
        a.user === b.user &&
        a.channel === b.channel &&
        a.isOwner === b.isOwner
    );
}

export function __getDecorators(props: DecoratorProps, type: "guild" | "dm"): JSX.Element | null {
    const entries = type === "guild" ? guildDecoratorEntries : dmDecoratorEntries;
    if (entries.length === 0) return null;

    MemoizedMemberListDecorators ??= React.memo(MemberListDecoratorsList, areMemberListDecoratorPropsEqual);
    return React.createElement(MemoizedMemberListDecorators, { decoratorProps: props, type, version: decoratorVersion });
}
