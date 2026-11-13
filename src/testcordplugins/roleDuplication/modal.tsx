/*
 * Vencord, a Discord client mod
 * Copyright (c) 2024 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { CheckedTextInput } from "@components/CheckedTextInput";
import { Margins } from "@utils/margins";
import { ModalContent, ModalHeader, ModalRoot, openModalLazy } from "@utils/modal";
import { Role } from "@vencord/discord-types";
import { Forms, GuildStore, PermissionsBits, PermissionStore, React, showToast, Toasts, Tooltip, UserStore } from "@webpack/common";

import { createRole } from "./api";

const getFontSize = (s: string) => {
    // [18, 18, 16, 16, 14, 12, 10]
    const sizes = [20, 20, 18, 18, 16, 14, 12];
    return sizes[s.length] ?? 4;
};

function getGuildCandidates() {
    const meId = UserStore.getCurrentUser()?.id;
    if (!meId) return [];

    return Object.values(GuildStore.getGuilds()).filter(g => {
        const canCreate = g.ownerId === meId ||
            (PermissionStore.getGuildPermissions(g) & PermissionsBits.MANAGE_ROLES) === PermissionsBits.MANAGE_ROLES;
        if (!canCreate) return false;
        return g;
    }).sort((a, b) => a.name.localeCompare(b.name));
}

function CloneModal({ role, icon }: { role: Role; icon?: string | null; }) {
    const [isCloning, setIsCloning] = React.useState(false);
    const [name, setName] = React.useState(role.name);

    const guilds = React.useMemo(() => getGuildCandidates(), [role.id]);
    const warningText: string = icon ? "warning: the icon won't be cloned in unsupported servers" : "";

    return (
        <>
            <Forms.FormTitle className={Margins.top20}>Custom Name</Forms.FormTitle>
            {React.createElement(CheckedTextInput as any, {
                value: name,
                onChange: (v: string) => {
                    setName(v);
                },
                validate: (v: string) =>
                    (v.length >= 1 && v.length <= 100)
                    || "Name must be between 1 and 100 characters"
            })}
            <p
                style={{ display: warningText ? "block" : "none" }}
                className="vc-rd-role-icon-warning-text"
            >
                {warningText}
            </p>
            <div style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "1em",
                padding: "1em 0.5em",
                justifyContent: "center",
                alignItems: "center"
            }}>
                {guilds.map(g => (
                    <Tooltip key={g.id} text={g.name}>
                        {({ onMouseLeave, onMouseEnter }) => (
                            <div
                                onMouseLeave={onMouseLeave}
                                onMouseEnter={onMouseEnter}
                                role="button"
                                aria-label={"Clone to " + g.name}
                                aria-disabled={isCloning}
                                style={{
                                    borderRadius: "50%",
                                    backgroundColor: "var(--background-secondary)",
                                    display: "inline-flex",
                                    justifyContent: "center",
                                    alignItems: "center",
                                    width: "4em",
                                    height: "4em",
                                    cursor: isCloning ? "not-allowed" : "pointer",
                                    filter: isCloning ? "brightness(50%)" : "none"
                                }}
                                onClick={isCloning ? void 0 : async () => {
                                    setIsCloning(true);
                                    try {
                                        await createRole(g, { ...role, name }, icon);
                                    } catch (err) {
                                        console.error("[RoleDuplication] Failed to clone role:", err);
                                        showToast("Failed to clone role.", Toasts.Type.FAILURE);
                                    } finally {
                                        setIsCloning(false);
                                    }
                                }}
                            >
                                {g.icon ? (
                                    <img
                                        aria-hidden
                                        style={{
                                            borderRadius: "50%",
                                            width: "100%",
                                            height: "100%",
                                        }}
                                        src={(g as any).getIconURL(512, true)}
                                        alt={g.name}
                                    />
                                ) : (
                                    <Forms.FormText
                                        style={{
                                            fontSize: getFontSize((g as any).acronym),
                                            width: "100%",
                                            overflow: "hidden",
                                            whiteSpace: "nowrap",
                                            textAlign: "center",
                                            cursor: isCloning ? "not-allowed" : "pointer",
                                        }}
                                    >
                                        {(g as any).acronym}
                                    </Forms.FormText>
                                )}
                            </div>
                        )}
                    </Tooltip>
                ))}
            </div>
        </>
    );
}

export function openModal(role: Role, url?: string | null) {
    return openModalLazy(async () => {
        return modalProps => (<ModalRoot {...modalProps}>
            <ModalHeader>
                {url ? <img
                    role="role-presentation"
                    aria-hidden
                    src={url}
                    alt=""
                    height={24}
                    width={24}
                    style={{ marginRight: "0.5em" }}
                /> : null}
                <Forms.FormText>Clone Role</Forms.FormText>
            </ModalHeader>
            <ModalContent>
                <CloneModal role={role} icon={url} />
            </ModalContent>
        </ModalRoot>);
    });
}
