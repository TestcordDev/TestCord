/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { RuntimeInterposition, RuntimeInterpositionPriority } from "@api/RuntimeInterposition";
import { migratePluginSettings } from "@api/Settings";
import { managedStyleRootNode } from "@api/Styles";
import { TestcordDevs } from "@utils/constants";
import { createAndAppendStyle } from "@utils/css";
import { Logger } from "@utils/Logger";
import { runAfterFirstRender } from "@utils/startup";
import definePlugin from "@utils/types";
import { filters, find } from "@webpack";
import {
    ChannelStore,
    FluxDispatcher,
    InviteActions,
    InviteStore,
    RestAPI,
    SelectedChannelStore,
    UserStore
} from "@webpack/common";

import {
    type AgeMethod,
    getOldBuildNumber,
    type InviteMethod,
    type NsfwMethod,
    setOnSettingsChanged,
    settings
} from "./settings";

const logger = new Logger("SetAge");

const AgeVerificationStatus = {
    TEEN: 2,
    ADULT: 3
} as const;

const CHANNEL_URL_RE = /\/(?:api\/v\d+\/)?channels\/(\d+)(?:\/|$)/;
const JOIN_URL_RE = /\/(?:api\/v\d+\/)?(?:invites\/[A-Za-z0-9_-]+|guilds\/\d+\/members\/@me)/;
const AGE_GATE_HIDE_CSS = 'div[data-testid="age-gate-nsfw_channel_underage"] { display: none !important; /* override Discord age gate overlay */ }';

const USER_DESCRIPTOR_PROPS = [
    "date_of_birth",
    "ageGroup",
    "ageVerificationStatus",
    "age_gate_done",
    "underage",
    "nsfwAllowed",
    "guild_nsfw_allowed"
] as const;

interface XhrRec {
    url: string;
    spoof: boolean;
}

let active = false;
let cancelDeferredInit: (() => void) | null = null;
const globalRestores: Array<() => void> = [];
const modeRestores: Array<() => void> = [];
let savedUserId: string | null = null;
let savedUserFlags: number | null = null;
let savedDirectAgeStatus: unknown = undefined;
let hasSavedDirectAgeStatus = false;
let savedUserDescriptors: Record<string, PropertyDescriptor | undefined> | null = null;
let origChannelIsNsfw: ((this: unknown, channel?: unknown) => boolean) | null = null;
let ageGateStyle: HTMLStyleElement | null = null;

function syncAgeGateStyle() {
    const shouldHide = active && (settings.store.ageMethod !== "off" || settings.store.nsfwMethod !== "off");
    if (shouldHide) {
        if (!ageGateStyle) {
            ageGateStyle = createAndAppendStyle("vc-setage-age-gate", managedStyleRootNode);
        }
        if (ageGateStyle.textContent !== AGE_GATE_HIDE_CSS) {
            ageGateStyle.textContent = AGE_GATE_HIDE_CSS;
        }
    } else if (ageGateStyle) {
        ageGateStyle.remove();
        ageGateStyle = null;
    }
}

function safe(label: string, fn: () => void) {
    try {
        fn();
    } catch (e) {
        logger.error(`${label} failed`, e);
    }
}

function safeFindByProps(...props: string[]): Record<string, any> | null {
    try {
        return (find(filters.byProps(...props), { isIndirect: true }) as Record<string, any> | null) ?? null;
    } catch {
        return null;
    }
}

function targetAgeStatus(): number {
    return settings.store.ageGroup === "teen" ? AgeVerificationStatus.TEEN : AgeVerificationStatus.ADULT;
}

function headerSpoofNsfwEnabled(): boolean {
    const m = settings.store.nsfwMethod as NsfwMethod;
    return m === "consent_and_spoof" || m === "all_nsfw";
}

function clientConsentEnabled(): boolean {
    return (settings.store.nsfwMethod as NsfwMethod) !== "off";
}

function channelDescriptorEnabled(): boolean {
    const m = settings.store.nsfwMethod as NsfwMethod;
    return m === "channel_descriptor" || m === "all_nsfw";
}

function inviteStoreUnlockEnabled(): boolean {
    const m = settings.store.inviteMethod as InviteMethod;
    return m === "store_only" || m === "full";
}

function inviteJoinSpoofEnabled(): boolean {
    return (settings.store.inviteMethod as InviteMethod) === "full";
}

function isNsfwChannelRequest(url: string): boolean {
    const m = CHANNEL_URL_RE.exec(url);
    if (!m) return false;

    try {
        const channel = ChannelStore?.getChannel?.(m[1]) as ({ nsfw?: boolean; nsfw_?: boolean; isNSFW?: () => boolean; }) | undefined;
        if (!channel) return false;
        if (channel.nsfw === true || channel.nsfw_ === true) return true;
        if (origChannelIsNsfw) return Boolean(origChannelIsNsfw.call(channel, channel));
        if (typeof channel.isNSFW === "function" && channel.isNSFW()) return true;
        return false;
    } catch {
        return false;
    }
}

function shouldSpoofUrl(url: string): boolean {
    // Every fetch/XHR in the client reaches this. Most are CDN, gateway or unrelated API
    // calls, so skip the regex and channel-store lookup unless the URL can match either rule.
    if (!url.includes("/channels/") && !url.includes("/invites/") && !url.includes("/members/@me")) return false;

    return (headerSpoofNsfwEnabled() && isNsfwChannelRequest(url))
        || (inviteJoinSpoofEnabled() && JOIN_URL_RE.test(url));
}

function decodeB64Json(s: string): Record<string, any> | null {
    try {
        return JSON.parse(atob(s));
    } catch {
        return null;
    }
}

function spoofSuperProps(raw: string, buildNumber: number): string {
    const json = decodeB64Json(raw);
    if (!json || typeof json !== "object") return raw;

    json.client_build_number = buildNumber;
    json.client_version = String(buildNumber);
    if ("client_app_flags" in json) json.client_app_flags = 0;
    delete json.is_verified_age;
    delete json.age_verification_status;

    return btoa(JSON.stringify(json));
}

/* ── Network header spoofing (XHR + RuntimeInterposition fetch) ─────────── */

function installNetworkHooks() {
    const proto = XMLHttpRequest.prototype as any;
    if (!proto.__vcSetAgeWrapped) {
        const origOpen = proto.open;
        const origSetHeader = proto.setRequestHeader;
        const recs = new WeakMap<XMLHttpRequest, XhrRec>();

        const wrappedOpen = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
            const urlStr = String(url);
            recs.set(this, { url: urlStr, spoof: active && shouldSpoofUrl(urlStr) });
            return origOpen.call(this, method, url as any, ...rest);
        };
        (wrappedOpen as any).__vcSetAgeWrapped = true;

        const wrappedSetHeader = function (this: XMLHttpRequest, k: string, v: string) {
            const rec = recs.get(this);
            if (active && rec?.spoof && k.toLowerCase() === "x-super-properties") {
                return origSetHeader.call(this, k, spoofSuperProps(String(v), getOldBuildNumber()));
            }
            return origSetHeader.call(this, k, v);
        };

        proto.open = wrappedOpen;
        proto.setRequestHeader = wrappedSetHeader;

        globalRestores.push(() => {
            if (proto.open === wrappedOpen) proto.open = origOpen;
            if (proto.setRequestHeader === wrappedSetHeader) proto.setRequestHeader = origSetHeader;
        });
    }

    const disposeFetch = RuntimeInterposition.register({
        owner: "SetAge",
        hook: "fetch",
        priority: RuntimeInterpositionPriority.BEHAVIOR,
        wrap: next => function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
            let modified = false;
            if (active) {
                try {
                    const url = typeof input === "string"
                        ? input
                        : input instanceof URL
                            ? input.href
                            : (input as Request)?.url;

                    if (url && shouldSpoofUrl(url)) {
                        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
                        const raw = headers.get("X-Super-Properties") ?? headers.get("x-super-properties");
                        if (raw) {
                            headers.set("X-Super-Properties", spoofSuperProps(raw, getOldBuildNumber()));
                            init = { ...init, headers };
                            modified = true;
                        }
                    }
                } catch (e) {
                    logger.error("fetch spoof failed", e);
                }
            }
            if (modified) return next.call(this, input, init);
            return next.apply(this, arguments as any);
        }
    });
    globalRestores.push(disposeFetch);
}

/* ── Invite & Action wrappers ──────────────────────────────────────────── */

function unlockInviteClone(originalInvite: any): any {
    if (!originalInvite || typeof originalInvite !== "object") return originalInvite;
    const invite = {
        ...originalInvite,
        guild: originalInvite.guild ? { ...originalInvite.guild } : undefined,
        channel: originalInvite.channel ? { ...originalInvite.channel } : undefined
    };
    invite.is_minimum_age_verified = true;
    if (invite.state === "AGE_VERIFICATION") invite.state = "RESOLVED";
    if (invite.guild) {
        invite.guild.nsfw = false;
        invite.guild.nsfw_level = 0;
        if (invite.guild.explicit_content_filter) invite.guild.explicit_content_filter = 0;
    }
    if (invite.channel) invite.channel.nsfw = false;
    return invite;
}

function installInviteHooks() {
    const store: any = InviteStore;
    if (typeof store?.getInvite === "function" && !store.getInvite.__vcSetAgeWrapped) {
        const originalGetInvite = store.getInvite;
        const wrappedGetInvite = function (this: unknown, ...args: any[]) {
            const res = originalGetInvite.apply(this, args);
            if (!active || !inviteStoreUnlockEnabled()) return res;
            try {
                return unlockInviteClone(res);
            } catch {
                return res;
            }
        };
        (wrappedGetInvite as any).__vcSetAgeWrapped = true;
        store.getInvite = wrappedGetInvite;
        globalRestores.push(() => {
            if (store.getInvite === wrappedGetInvite) store.getInvite = originalGetInvite;
        });
    }

    if (typeof store?.getInvites === "function" && !store.getInvites.__vcSetAgeWrapped) {
        const originalGetInvites = store.getInvites;
        const wrappedGetInvites = function (this: unknown, ...args: any[]) {
            const res = originalGetInvites.apply(this, args);
            if (!active || !inviteStoreUnlockEnabled() || !Array.isArray(res)) return res;
            try {
                return res.map(unlockInviteClone);
            } catch {
                return res;
            }
        };
        (wrappedGetInvites as any).__vcSetAgeWrapped = true;
        store.getInvites = wrappedGetInvites;
        globalRestores.push(() => {
            if (store.getInvites === wrappedGetInvites) store.getInvites = originalGetInvites;
        });
    }

    const actions: any = InviteActions;
    const acceptName = actions && ["acceptInvite", "acceptInviteWithConfirmation"].find(n => typeof actions[n] === "function");
    if (actions && acceptName && !actions[acceptName].__vcSetAgeWrapped) {
        const originalAccept = actions[acceptName];
        const wrappedAccept = async function (this: unknown, ...args: any[]) {
            try {
                return await originalAccept.apply(this, args);
            } catch (err) {
                const msg = String((err as any)?.message ?? err ?? "").toLowerCase();
                const isAgeGate = msg.includes("age") || msg.includes("nsfw") || msg.includes("age-group");
                if (!active || !inviteJoinSpoofEnabled() || !isAgeGate) throw err;

                const code = args[0];
                logger.info("acceptInvite blocked by age gate, retrying via RestAPI.");
                try {
                    const res = await RestAPI.post({
                        url: `/invites/${encodeURIComponent(String(code))}`,
                        body: {},
                        retries: 0
                    });
                    if (res?.ok === false) throw new Error(`RestAPI rejected join: ${res?.status ?? "unknown"}`);
                    FluxDispatcher.dispatch({
                        type: "INVITE_RESOLVE_SUCCESS",
                        invite: { code, state: "RESOLVED" }
                    });
                    return res;
                } catch (apiErr) {
                    logger.error("RestAPI fallback for acceptInvite failed", apiErr);
                    throw err;
                }
            }
        };
        (wrappedAccept as any).__vcSetAgeWrapped = true;
        actions[acceptName] = wrappedAccept;
        globalRestores.push(() => {
            if (actions[acceptName] === wrappedAccept) actions[acceptName] = originalAccept;
        });
    }
}

/* ── User / Stage / ChannelNSFW method handlers ────────────────────────── */

function restoreUserMutations() {
    const user = UserStore?.getCurrentUser?.() as any;
    if (user && savedUserId === user.id) {
        if (savedUserDescriptors) {
            for (const prop of USER_DESCRIPTOR_PROPS) {
                const orig = savedUserDescriptors[prop];
                try {
                    if (orig) Object.defineProperty(user, prop, orig);
                    else delete user[prop];
                } catch { /* ignore */ }
            }
        }
        if (savedUserFlags !== null && typeof user.flags === "number") {
            try { user.flags = savedUserFlags; } catch { /* ignore */ }
        }
        if (hasSavedDirectAgeStatus) {
            try { user.ageVerificationStatus = savedDirectAgeStatus; } catch { /* ignore */ }
        }
    }
    savedUserId = null;
    savedUserFlags = null;
    savedUserDescriptors = null;
    savedDirectAgeStatus = undefined;
    hasSavedDirectAgeStatus = false;
}

function clearModeRestores() {
    while (modeRestores.length) {
        const restore = modeRestores.pop();
        try { restore?.(); } catch (e) { logger.error("mode restore failed", e); }
    }
    restoreUserMutations();
}

function applyUserAgeMethod() {
    const method = settings.store.ageMethod as AgeMethod;
    if (method === "off") return;

    const user = UserStore?.getCurrentUser?.() as any;
    if (!user) return;
    const status = targetAgeStatus();

    if (method === "flux" || method === "combined") {
        if (user.ageVerificationStatus !== status) {
            FluxDispatcher.dispatch({ type: "INITIATE_AGE_VERIFICATION" });
            FluxDispatcher.dispatch({ type: "CLOSE_AGE_VERIFICATION_MODAL", status });
        }
    }

    if (method === "direct") {
        const freshUser = UserStore?.getCurrentUser?.() as any;
        if (!freshUser) return;
        if (savedUserId !== freshUser.id) {
            savedUserId = freshUser.id;
            savedDirectAgeStatus = freshUser.ageVerificationStatus;
            hasSavedDirectAgeStatus = true;
        }
        freshUser.ageVerificationStatus = status;
    }

    if (method === "descriptor" || method === "combined") {
        const freshUser = UserStore?.getCurrentUser?.() as any;
        if (!freshUser) return;
        if (savedUserId !== freshUser.id || !savedUserDescriptors) {
            savedUserId = freshUser.id;
            savedUserFlags = typeof freshUser.flags === "number" ? freshUser.flags : null;
            const descs: Record<string, PropertyDescriptor | undefined> = {};
            for (const prop of USER_DESCRIPTOR_PROPS) {
                descs[prop] = Object.getOwnPropertyDescriptor(freshUser, prop);
            }
            savedUserDescriptors = descs;
        }
        const adultDob = status === AgeVerificationStatus.TEEN ? "2010-01-01" : "1997-11-24";
        Object.defineProperties(freshUser, {
            date_of_birth: { get: () => adultDob, configurable: true },
            ageGroup: { get: () => (status === AgeVerificationStatus.TEEN ? 2 : 1), configurable: true },
            ageVerificationStatus: { get: () => status, configurable: true },
            age_gate_done: { get: () => true, configurable: true },
            underage: { get: () => false, configurable: true },
            nsfwAllowed: { get: () => true, configurable: true },
            guild_nsfw_allowed: { get: () => true, configurable: true }
        });
        if (typeof freshUser.flags === "number") {
            freshUser.flags |= 2;
            freshUser.flags |= (1 << 18);
        }
    }
}

function applyClientNsfwConsent() {
    if (!clientConsentEnabled()) return;

    const user = UserStore?.getCurrentUser?.() as any;
    if (user && user.nsfwAllowed !== true) {
        const map = (UserStore as any).getUsers?.();
        const updated = user.set?.("nsfwAllowed", true);
        if (map && updated && typeof map === "object") {
            map[user.id] = updated;
            UserStore.emitChange();
        }
    }

    const channel = ChannelStore?.getChannel?.(SelectedChannelStore?.getChannelId?.());
    if (channel?.guild_id) {
        FluxDispatcher.dispatch({ type: "GUILD_NSFW_AGREE", guildId: channel.guild_id });
    }
}

function reconcileDynamicPatches() {
    clearModeRestores();
    syncAgeGateStyle();
    if (!active) return;

    if (settings.store.stageMethod === "unlock") {
        const StageStore = safeFindByProps("isStageSpeakerAllowed");
        if (StageStore) {
            const origAllowed = StageStore.isStageSpeakerAllowed;
            const origStatus = StageStore.getStageSpeakerVerificationStatus;
            StageStore.isStageSpeakerAllowed = () => true;
            StageStore.getStageSpeakerVerificationStatus = () => ({ verified: true });
            modeRestores.push(() => {
                StageStore.isStageSpeakerAllowed = origAllowed;
                StageStore.getStageSpeakerVerificationStatus = origStatus;
            });
        }
    }

    if (channelDescriptorEnabled()) {
        const ChannelNSFW = safeFindByProps("isNSFW");
        if (ChannelNSFW) {
            const origDescriptor = Object.getOwnPropertyDescriptor(ChannelNSFW, "isNSFW");
            origChannelIsNsfw = typeof ChannelNSFW.isNSFW === "function"
                ? (ChannelNSFW.isNSFW as (this: unknown, channel?: unknown) => boolean)
                : null;
            Object.defineProperty(ChannelNSFW, "isNSFW", {
                get: () => () => false,
                configurable: true
            });
            modeRestores.push(() => {
                origChannelIsNsfw = null;
                if (origDescriptor) Object.defineProperty(ChannelNSFW, "isNSFW", origDescriptor);
                else delete ChannelNSFW.isNSFW;
            });
        }
    }

    safe("applyUserAgeMethod", applyUserAgeMethod);
    safe("applyClientNsfwConsent", applyClientNsfwConsent);
}

function applyCurrentUserAndChannel() {
    if (!active) return;
    safe("applyUserAgeMethod", applyUserAgeMethod);
    safe("applyClientNsfwConsent", applyClientNsfwConsent);
}

migratePluginSettings("SetAge", "SetAgeBypass", "NSFWGateBypass", "TrustMeBro");
export default definePlugin({
    id: "SetAge",
    name: "SetAge",
    description: "Unified age-gate and NSFW bypass with selectable methods (Flux modal dispatch, property descriptors, direct status field, Stage speaker unlock, InviteStore/join gate, and NSFW old-client header spoofing).",
    tags: ["Utility", "Privacy"],
    aliases: ["SetAgeBypass", "NSFWGateBypass", "TrustMeBro", "NoAgeVerif"],
    searchTerms: ["age", "verify", "nsfw", "bypass", "SetAgeBypass", "NSFWGateBypass", "TrustMeBro"],
    authors: [
        TestcordDevs.x2b,
        { name: "dxrx99", id: 1463629522359423152n },
        { name: "omaw", id: 1474576133088481351n },
        { name: "Menhera.st Team", id: 1325012503419420734n },
        TestcordDevs.dsghwww_41599
    ],
    settings,

    start() {
        active = true;
        setOnSettingsChanged(reconcileDynamicPatches);
        installNetworkHooks();
        cancelDeferredInit?.();
        cancelDeferredInit = runAfterFirstRender(() => {
            cancelDeferredInit = null;
            if (!active) return;
            installInviteHooks();
            reconcileDynamicPatches();
        }, { delayMs: 50 });
    },

    stop() {
        active = false;
        cancelDeferredInit?.();
        cancelDeferredInit = null;
        setOnSettingsChanged(null);
        clearModeRestores();
        syncAgeGateStyle();
        while (globalRestores.length) {
            const restore = globalRestores.pop();
            try { restore?.(); } catch (e) { logger.error("restore failed", e); }
        }
    },

    flux: {
        CURRENT_USER_UPDATE() { applyCurrentUserAndChannel(); },
        USER_UPDATE() { applyCurrentUserAndChannel(); },
        CONNECTION_OPEN() { applyCurrentUserAndChannel(); },
        CHANNEL_SELECT() { safe("applyClientNsfwConsent", applyClientNsfwConsent); }
    }
});
