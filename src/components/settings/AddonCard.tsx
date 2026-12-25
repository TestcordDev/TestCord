/*
 * Vencord, a modification for Discord's desktop app
 * Copyright (c) 2023 Vendicated and contributors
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

import "./AddonCard.css";

import { Badge } from "@components/Badge";
import { BaseText } from "@components/BaseText";
import { Switch } from "@components/Switch";
import { classNameFactory } from "@utils/css";
import { classes } from "@utils/misc";
import { Tooltip, useRef } from "@webpack/common";
import type { KeyboardEventHandler, MouseEvent, MouseEventHandler, ReactNode } from "react";

const cl = classNameFactory("vc-addon-");

function stopPropagation(e: MouseEvent) {
    e.stopPropagation();
}

interface Props {
    name: ReactNode;
    description: ReactNode;
    enabled: boolean;
    setEnabled: (enabled: boolean) => void;
    disabled?: boolean;
    isNew?: boolean;
    sourceBadge?: ReactNode;
    warningBadge?: ReactNode;
    tooltip?: string;
    className?: string;
    leadingControl?: ReactNode;
    role?: string;
    tabIndex?: number;
    ariaChecked?: boolean;
    onClick?: MouseEventHandler<HTMLDivElement>;
    onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
    onMouseEnter?: MouseEventHandler<HTMLDivElement>;
    onMouseLeave?: MouseEventHandler<HTMLDivElement>;

    infoButton?: ReactNode;
    footer?: ReactNode;
    author?: ReactNode;
}

export function AddonCard({
    disabled,
    isNew,
    sourceBadge,
    warningBadge,
    tooltip,
    className,
    leadingControl,
    role,
    tabIndex,
    ariaChecked,
    onClick,
    onKeyDown,
    name,
    infoButton,
    footer,
    author,
    enabled,
    setEnabled,
    description,
    onMouseEnter,
    onMouseLeave
}: Props) {
    const titleRef = useRef<HTMLDivElement>(null);
    const titleContainerRef = useRef<HTMLDivElement>(null);

    return (
        <div
            className={classes(cl("card", { "card-disabled": disabled }), className)}
            role={role}
            tabIndex={tabIndex}
            aria-checked={ariaChecked}
            onClick={onClick}
            onKeyDown={onKeyDown}
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
        >
            <div className={cl("header")}>
                {leadingControl}

                <div className={cl("name-author")}>
                    <BaseText size="md" weight="bold" className={cl("name")}>
                        <div ref={titleContainerRef} className={cl("title-container")}>
                            <div
                                ref={titleRef}
                                className={cl("title")}
                                // onMouseEnter, not onMouseOver: over bubbles, so moving the
                                // pointer between descendants re-ran this for every card in
                                // the grid, and each run forced a layout via clientWidth and
                                // scrollWidth before writing two custom properties back.
                                onMouseEnter={() => {
                                    const title = titleRef.current;
                                    const titleContainer = titleContainerRef.current;
                                    if (!title || !titleContainer) return;

                                    const overflow = title.scrollWidth - titleContainer.clientWidth;
                                    title.style.setProperty("--offset", `${-overflow}px`);
                                    title.style.setProperty("--duration", `${Math.max(0.5, overflow / 7)}s`);
                                }}
                            >
                                {name}
                            </div>
                        </div>
                        {isNew && <Badge text="NEW" variant="danger" />}
                    </BaseText>

                    {!!author && (
                        <BaseText size="md" color="text-subtle" className={cl("author")}>
                            {author}
                        </BaseText>
                    )}
                </div>

                {!!sourceBadge && (
                    <Tooltip text={tooltip}>
                        {({ onMouseEnter, onMouseLeave }) => (
                            <div
                                className={cl("source")}
                                onMouseEnter={onMouseEnter}
                                onMouseLeave={onMouseLeave}
                            >
                                {sourceBadge}
                            </div>
                        )}
                    </Tooltip>
                )}

                {warningBadge}

                {infoButton}

                {onClick ? (
                    <div className={cl("switch-stop")} onClick={stopPropagation}>
                        <Switch
                            checked={enabled}
                            onChange={setEnabled}
                            disabled={disabled}
                        />
                    </div>
                ) : (
                    <Switch
                        checked={enabled}
                        onChange={setEnabled}
                        disabled={disabled}
                    />
                )}
            </div>

            <div
                className={cl("note")}
                style={{ lineHeight: "1.25em", fontSize: "small" }}
                title={description ? description.toString() : ""}
            >
                {description}
            </div>

            {footer && <div className={cl("footer")}>{footer}</div>}
        </div>
    );
}
