/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import { TestcordDevs } from "@utils/constants";
import { sleep } from "@utils/misc";
import {
    ModalCloseButton,
    ModalContent,
    ModalFooter,
    ModalHeader,
    ModalRoot,
    ModalSize,
    openModal
} from "@utils/modal";
import definePlugin from "@utils/types";
import { Channel, Guild, RenderModalProps } from "@vencord/discord-types";
import {
    Button,
    ChannelStore,
    Menu,
    PermissionsBits,
    PermissionStore,
    React,
    RestAPI,
    Text,
    UserStore
} from "@webpack/common";

const CATEGORY_TYPE = 4;
const REQUEST_DELAY_MS = 350;
const MAX_RETRIES = 4;
const MAX_ERROR_LINES = 30;

/*
 * Server-wide permissions that do not apply to channel overwrites.
 * Remaining bits are additionally checked via PermissionStore.can(bit, channel).
 */
const GUILD_ONLY_PERMISSIONS = new Set([
    "ADMINISTRATOR",
    "KICK_MEMBERS",
    "BAN_MEMBERS",
    "MANAGE_GUILD",
    "VIEW_AUDIT_LOG",
    "VIEW_GUILD_ANALYTICS",
    "CHANGE_NICKNAME",
    "MANAGE_NICKNAMES",
    "MANAGE_GUILD_EXPRESSIONS",
    "MANAGE_EMOJIS_AND_STICKERS",
    "CREATE_GUILD_EXPRESSIONS",
    "MODERATE_MEMBERS",
    "VIEW_CREATOR_MONETIZATION_ANALYTICS",
    "MANAGE_ROLES"
]);

function errorText(error: any): string {
    const status = error?.status ?? error?.response?.status;
    const code = error?.body?.code ?? error?.data?.code;
    const message = error?.body?.message ?? error?.data?.message ?? error?.message ?? String(error);
    return [
        status != null ? `HTTP ${status}` : "",
        message,
        code != null ? `code ${code}` : ""
    ].filter(Boolean).join(", ");
}

function getGuildChannels(guildId: string): Channel[] {
    const all = (ChannelStore as any).getMutableGuildChannelsForGuild(guildId) as Record<string, Channel> | undefined;
    if (!all) return [];

    return Object.values(all)
        .filter(channel => !channel.isThread?.())
        .sort((a, b) =>
            Number(b.type === CATEGORY_TYPE) - Number(a.type === CATEGORY_TYPE) ||
            ((a as any).position ?? 0) - ((b as any).position ?? 0)
        );
}

function hasGuildPermission(guild: Guild): boolean {
    return PermissionStore.can(PermissionsBits.ADMINISTRATOR, guild)
        || PermissionStore.can(PermissionsBits.MANAGE_ROLES, guild);
}

/**
 * Builds a mask from known permission bits that the client considers available
 * in the channel context. Server-side validation is still authoritative, so the
 * API may reject individual changes. Guild-only permissions are excluded.
 */
function computeAllowMask(channel: Channel): bigint {
    let mask = 0n;

    for (const [name, bit] of Object.entries(PermissionsBits) as [string, unknown][]) {
        if (typeof bit !== "bigint" || GUILD_ONLY_PERMISSIONS.has(name)) continue;

        try {
            if (PermissionStore.can(bit as bigint, channel)) mask |= bit as bigint;
        } catch {
            // Some client builds include permission bits unsupported by this channel type.
        }
    }

    return mask;
}

async function putOverwrite(channel: Channel, userId: string, allow: bigint, signal: AbortSignal): Promise<void> {
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        signal.throwIfAborted();
        if (UserStore.getCurrentUser()?.id !== userId) throw new Error("Active account changed. Operation stopped.");
        try {
            await RestAPI.put({
                url: `/channels/${channel.id}/permissions/${userId}`,
                body: {
                    id: userId,
                    type: 1,
                    allow: allow.toString(),
                    deny: "0"
                }
            });
            return;
        } catch (error: any) {
            const status = error?.status ?? error?.response?.status;
            if (status === 429 && attempt < MAX_RETRIES - 1) {
                const retryAfter = Number(error?.body?.retry_after ?? error?.data?.retry_after ?? 1);
                await sleep(Math.max(1000, retryAfter * 1000) + 150);
                continue;
            }
            throw error;
        }
    }

    throw new Error("Exceeded maximum retries after rate limit.");
}

interface Progress {
    done: number;
    total: number;
    ok: number;
    skipped: number;
    failed: number;
}

const activeRuns = new Set<AbortController>();

function GimmeModal({ modalProps, guild }: { modalProps: RenderModalProps; guild: Guild; }) {
    const [phase, setPhase] = React.useState<"confirm" | "running" | "done">("confirm");
    const [progress, setProgress] = React.useState<Progress>({
        done: 0, total: 0, ok: 0, skipped: 0, failed: 0
    });
    const [current, setCurrent] = React.useState("");
    const [errors, setErrors] = React.useState<string[]>([]);
    const stopped = React.useRef(false);
    const closed = React.useRef(false);
    const controller = React.useRef<AbortController | null>(null);

    React.useEffect(() => () => {
        stopped.current = true;
        closed.current = true;
        controller.current?.abort();
    }, []);

    const canManageRoles = hasGuildPermission(guild);

    const close = () => {
        stopped.current = true;
        closed.current = true;
        controller.current?.abort();
        modalProps.onClose();
    };

    const start = async () => {
        if (!hasGuildPermission(guild)) {
            setErrors(["Insufficient server permissions: MANAGE_ROLES or ADMINISTRATOR is required."]);
            setPhase("done");
            return;
        }

        stopped.current = false;
        const ctrl = new AbortController();
        controller.current = ctrl;
        activeRuns.add(ctrl);
        const me = UserStore.getCurrentUser()?.id;
        if (!me) {
            activeRuns.delete(ctrl);
            setErrors(["Could not determine the current user."]);
            setPhase("done");
            return;
        }

        const channels = getGuildChannels(guild.id);
        const p: Progress = { done: 0, total: channels.length, ok: 0, skipped: 0, failed: 0 };
        const errs: string[] = [];

        setPhase("running");
        setErrors([]);
        setProgress({ ...p });

        for (const channel of channels) {
            if (stopped.current || ctrl.signal.aborted) break;
            setCurrent(channel.name ?? channel.id);

            /*
             * MANAGE_ROLES is checked at the server level rather than per channel.
             * Checking PermissionStore.can(MANAGE_ROLES, channel) here previously caused
             * channels to be falsely skipped in some client builds.
             */
            const allow = computeAllowMask(channel);

            if (allow === 0n) {
                p.skipped++;
            } else {
                try {
                    await putOverwrite(channel, me, allow, ctrl.signal);
                    p.ok++;
                } catch (error) {
                    if (ctrl.signal.aborted) break;
                    p.failed++;
                    if (errs.length < MAX_ERROR_LINES) {
                        errs.push(`#${channel.name ?? channel.id}: ${errorText(error)}`);
                    }
                }
                await sleep(REQUEST_DELAY_MS);
            }

            p.done++;
            if (closed.current) break;
            setProgress({ ...p });
        }

        activeRuns.delete(ctrl);
        if (closed.current) return;
        if (stopped.current && errs.length < MAX_ERROR_LINES) {
            errs.push("Operation stopped by user.");
        }
        setErrors(errs);
        setCurrent("");
        setPhase("done");
    };

    const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

    return (
        <ModalRoot {...modalProps} onClose={close} size={ModalSize.MEDIUM}>
            <ModalHeader>
                <Text variant="heading-lg/semibold" style={{ flexGrow: 1 }}>
                    Apply All Channel Permissions
                </Text>
                <ModalCloseButton onClick={close} />
            </ModalHeader>

            <ModalContent>
                <div style={{ padding: "16px 0", display: "flex", flexDirection: "column", gap: 12 }}>
                    {phase === "confirm" && (
                        <>
                            <Text variant="text-md/normal">
                                Server: <b>{guild.name}</b>
                            </Text>
                            <Text variant="text-md/normal">
                                This will attempt to create a personal permission overwrite for your account in every
                                category and channel using the channel permissions available to you. Discord may still
                                reject individual changes on the server.
                            </Text>
                            <Text variant="text-sm/normal" style={{ opacity: 0.8 }}>
                                Note: any existing personal overwrite on a channel will be replaced with the computed allow
                                mask and deny = 0. Make sure this matches what you intend. Threads are skipped, while
                                categories and regular channels are processed separately.
                            </Text>
                            {!canManageRoles && (
                                <Text variant="text-sm/semibold" style={{ color: "var(--text-danger, #f23f42)" }}>
                                    Requires MANAGE_ROLES or ADMINISTRATOR on this server. Server-side permission checks
                                    cannot be bypassed.
                                </Text>
                            )}
                        </>
                    )}

                    {phase !== "confirm" && (
                        <>
                            <div style={{
                                height: 8,
                                borderRadius: 4,
                                overflow: "hidden",
                                background: "var(--background-modifier-accent)"
                            }}>
                                <div style={{
                                    height: "100%",
                                    width: `${pct}%`,
                                    background: "var(--brand-500, #5865f2)",
                                    transition: "width .15s"
                                }} />
                            </div>
                            <Text variant="text-md/normal">
                                {progress.done} / {progress.total}
                                {phase === "running" && current ? ` (#${current})` : ""}
                            </Text>
                            <Text variant="text-sm/normal">
                                Applied: {progress.ok} · Skipped: {progress.skipped} · Failed: {progress.failed}
                            </Text>
                        </>
                    )}

                    {phase === "done" && errors.length > 0 && (
                        <div style={{
                            maxHeight: 220,
                            overflowY: "auto",
                            padding: 8,
                            borderRadius: 4,
                            fontFamily: "var(--font-code, monospace)",
                            fontSize: 12,
                            background: "var(--background-secondary, rgba(0,0,0,.2))"
                        }}>
                            {errors.map((line, i) => <div key={i}>{line}</div>)}
                            {progress.failed > MAX_ERROR_LINES && (
                                <div>Showing the first {MAX_ERROR_LINES} errors.</div>
                            )}
                        </div>
                    )}

                    {phase === "done" && (
                        <Text variant="text-md/semibold">
                            {stopped.current ? "Stopped." : "Done."}
                        </Text>
                    )}
                </div>
            </ModalContent>

            <ModalFooter>
                {phase === "confirm" && (
                    <>
                        <Button color={Button.Colors.RED} onClick={start} disabled={!canManageRoles}>
                            Apply Permissions
                        </Button>
                        <Button color={Button.Colors.TRANSPARENT} look={Button.Looks.LINK} onClick={close}>
                            Cancel
                        </Button>
                    </>
                )}
                {phase === "running" && (
                    <Button color={Button.Colors.RED} onClick={() => { stopped.current = true; controller.current?.abort(); }}>
                        Stop
                    </Button>
                )}
                {phase === "done" && <Button onClick={close}>Close</Button>}
            </ModalFooter>
        </ModalRoot>
    );
}

function openGimmeModal(guild: Guild) {
    openModal(props => <GimmeModal modalProps={props} guild={guild} />);
}

const guildContextPatch: NavContextMenuPatchCallback = (children, { guild }: { guild?: Guild; }) => {
    if (!guild) return;

    children.push(
        <Menu.MenuSeparator />,
        <Menu.MenuItem
            id="vc-gimme-all-permissions"
            label="Apply All Channel Permissions"
            color="danger"
            action={() => openGimmeModal(guild)}
        />
    );
};

export default definePlugin({
    id: "GimmeAllPermissions",
    name: "GimmeAllPermissions",
    description: "Applies available personal permission overwrites to categories and channels in a server.",
    authors: [TestcordDevs.dsghwww_41599],
    stop() {
        for (const ctrl of activeRuns) ctrl.abort();
        activeRuns.clear();
    },
    contextMenus: {
        "guild-context": guildContextPatch
    }
});
