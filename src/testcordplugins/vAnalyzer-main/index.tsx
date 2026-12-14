/*
 * Vencord, a Discord client mod
 * Copyright (c) 2025 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style/styles.css";

import { findGroupChildrenByChildId, NavContextMenuPatchCallback } from "@api/ContextMenu";
import { RuntimeInteractions } from "@api/RuntimeInterposition";
import { Button, TextButton } from "@components/Button";
import { LinkIcon, OpenExternalIcon, SafetyIcon } from "@components/Icons";
import { closeModal, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin from "@utils/types";
import { Message } from "@vencord/discord-types";
import { ConfirmModal, Menu, React, TextInput, useState } from "@webpack/common";

import { AnalysisAccessory, handleAnalysis, hasAnalysisResult } from "./AnalysisAccesory";
import { analyzeWithCertPL } from "./analyzers/CertPL";
import { analyzeUserWithCordCat } from "./analyzers/CordCat";
import { analyzeWithCrtSh } from "./analyzers/CrtSh";
import { analyzeDiscordInvite, isDiscordInvite } from "./analyzers/DiscordInvite";
import { analyzeWithFishFish } from "./analyzers/FishFish";
import { analyzeFileWithHybridAnalysis, analyzeUrlWithHybridAnalysis } from "./analyzers/HybridAnalysis";
import { runModularScan } from "./analyzers/ModularScan";
import { analyzeWithSucuri } from "./analyzers/Sucuri";
import { analyzeWithVirusTotal } from "./analyzers/VirusTotal";
import { analyzeWithWhereGoes } from "./analyzers/WhereGoes";
import { autoAnalyzeMessage, clearAutoAnalyzeState, extractUrlsFromMessage, isScannableAttachment, manualAnalyzeUrls } from "./autoAnalyze";
import { getLinkThreat, isLinkProtectionActive, startLinkProtection, stopLinkProtection } from "./linkProtection";
import { getModulesSync } from "./modularScanStore";
import { settings } from "./settings";
import { clearThreats, getThreat } from "./threatStore";
import { initFilters, setCustomBlocklist, setCustomWhitelist } from "./urlFilter";
import { extractCdnFileUrls, truncateUrl } from "./utils";

const pendingAnalysis = new Set<ReturnType<typeof setTimeout>>();

async function genericAnalyze(messageId: string, url: string, analyzer: (url: string, silent: boolean) => Promise<any>, silent = false) {
    const result = await analyzer(url, silent);
    if (result) {
        handleAnalysis(messageId, result, url);
    }
}

async function genericAnalyzeFile(messageId: string, fileUrl: string, fileName: string, analyzer: (url: string, name: string, silent: boolean) => Promise<any>, silent = false) {
    const result = await analyzer(fileUrl, fileName, silent);
    if (result) {
        handleAnalysis(messageId, result, fileUrl);
    }
}

function openExternal(url: string) {
    VencordNative.native.openExternal(url);
}

function extractUserIdFromContext(context: any): string | undefined {
    if (!context || typeof context !== "object") return undefined;

    const id = context.id ?? context.userId ?? context.targetUserId ?? context.user?.id;
    if (typeof id === "string" && /^\d{17,20}$/.test(id)) return id;
    if ((typeof id === "number" || typeof id === "bigint") && /^\d{17,20}$/.test(String(id))) return String(id);

    return undefined;
}

function FindUserByIdModal({ modalProps }: { modalProps: any; }) {
    const [userId, setUserId] = useState("");

    function submit() {
        const id = userId.trim();
        if (!id) return;
        modalProps.onClose();
        analyzeUserWithCordCat(id, id);
    }

    return (
        <ModalRoot {...modalProps} size={ModalSize.SMALL}>
            <ModalHeader>
                <span style={{ fontWeight: 700, fontSize: "16px", color: "var(--white-500, #fff)" }}>Find User by ID — CordCat</span>
            </ModalHeader>
            <ModalContent style={{ padding: "16px" }}>
                <p style={{ marginBottom: "10px", color: "var(--text-muted)", fontSize: "13px" }}>
                    Enter a Discord User ID to query CordCat:
                </p>
                <TextInput
                    autoFocus
                    placeholder="447812212241989632"
                    value={userId}
                    onChange={setUserId}
                    onKeyDown={(e: React.KeyboardEvent) => { if (e.key === "Enter") submit(); }}
                />
            </ModalContent>
            <ModalFooter>
                <Button onClick={submit} disabled={!userId.trim()}>Look Up</Button>
                <TextButton variant="link" onClick={modalProps.onClose} style={{ marginLeft: "8px" }}>
                    Cancel
                </TextButton>
            </ModalFooter>
        </ModalRoot>
    );
}

function openFindUserByIdModal() {
    openModal(modalProps => <FindUserByIdModal modalProps={modalProps} />);
}

function getUserSearchLinks(userId: string) {
    const encodedId = encodeURIComponent(userId);
    return [
        { id: "top-gg", label: "top.gg", url: `https://top.gg/user/${encodedId}` },
        { id: "discordhub", label: "DiscordHub", url: `https://discordhub.com/profile/${encodedId}` }
    ];
}

function getServerSearchLinks(guildId: string) {
    const encodedId = encodeURIComponent(guildId);
    return [
        { id: "disboard", label: "Disboard", url: `https://disboard.org/es/server/${encodedId}` },
        { id: "discordservers", label: "DiscordServers", url: `https://discordservers.com/server/${encodedId}` }
    ];
}

const urlAnalyzers = [
    { id: "auto-url-checks", label: "Run all automatic checks", fn: null as null },
    { id: "wg", label: "Trace URL with WhereGoes", fn: analyzeWithWhereGoes },
    { id: "crtsh", label: "Check certificates (crt.sh)", fn: analyzeWithCrtSh },
    { id: "certpl", label: "Check blocklist (CERT.PL)", fn: analyzeWithCertPL },
    { id: "fishfish", label: "Check phishing (FishFish)", fn: analyzeWithFishFish },
    { id: "sucuri", label: "Check reputation (Sucuri)", fn: analyzeWithSucuri },
    { id: "ha-url", label: "Scan URL (Hybrid Analysis)", fn: analyzeUrlWithHybridAnalysis },
];

const fileAnalyzers = [
    { id: "vt", label: "Scan file with VirusTotal", fn: (msgId: string, url: string, _name: string) => genericAnalyze(msgId, url, (u, s) => analyzeWithVirusTotal(msgId, u, s)) },
    { id: "ha-file", label: "Scan file with Hybrid Analysis", fn: (msgId: string, url: string, name: string) => genericAnalyzeFile(msgId, url, name, analyzeFileWithHybridAnalysis) },
];

const messageCtxPatch: NavContextMenuPatchCallback = (children, { message }: { message: Message; }) => {
    const attachments = (message.attachments ?? []).filter(isScannableAttachment);
    const hasAttachments = attachments.length > 0;
    const urls = extractUrlsFromMessage(message);
    const inviteUrls = urls.filter(isDiscordInvite);
    const normalUrls = urls.filter(u => !isDiscordInvite(u));
    const cdnFiles = extractCdnFileUrls(normalUrls);
    const hasUrls = normalUrls.length > 0;
    const hasCdnFiles = cdnFiles.length > 0;
    const hasInvites = inviteUrls.length > 0;

    const group = findGroupChildrenByChildId("copy-text", children)
        ?? findGroupChildrenByChildId("copy-link", children)
        ?? children;

    if (settings.store.enableCordCat) {
        const authorName = message.author.username || message.author.id;
        group.push(
            <Menu.MenuItem
                id="vc-analyze-author-cordcat"
                label="Scan author with CordCat"
                icon={SafetyIcon}
                action={() => analyzeUserWithCordCat(message.author.id, authorName)}
            />
        );
    }

    if (settings.store.enableFindUserById) {
        group.push(
            <Menu.MenuItem
                id="vc-analyze-find-user-by-id"
                label="Find User by ID"
                icon={SafetyIcon}
                action={openFindUserByIdModal}
            />
        );
    }

    if (!hasAttachments && !hasUrls && !hasInvites && !hasCdnFiles) return;

    if (hasAttachments) {
        for (const analyzer of fileAnalyzers) {
            if (attachments.length === 1) {
                group.push(
                    <Menu.MenuItem
                        id={`vc-analyze-${analyzer.id}`}
                        label={analyzer.label}
                        icon={SafetyIcon}
                        action={() => analyzer.fn(message.id, attachments[0].url, attachments[0].filename)}
                    />
                );
            } else {
                group.push(
                    <Menu.MenuItem
                        id={`vc-analyze-${analyzer.id}`}
                        label={analyzer.label}
                        icon={SafetyIcon}
                    >
                        {attachments.map((attachment, i) => (
                            <Menu.MenuItem
                                id={`vc-analyze-${analyzer.id}-${i}`}
                                key={attachment.id}
                                label={attachment.filename}
                                action={() => analyzer.fn(message.id, attachment.url, attachment.filename)}
                            />
                        ))}
                    </Menu.MenuItem>
                );
            }
        }
    }

    if (hasCdnFiles) {
        for (const analyzer of fileAnalyzers) {
            if (cdnFiles.length === 1) {
                group.push(
                    <Menu.MenuItem
                        id={`vc-analyze-cdn-${analyzer.id}`}
                        label={`${analyzer.label} (${cdnFiles[0].fileName})`}
                        icon={SafetyIcon}
                        action={() => analyzer.fn(message.id, cdnFiles[0].url, cdnFiles[0].fileName)}
                    />
                );
            } else {
                group.push(
                    <Menu.MenuItem
                        id={`vc-analyze-cdn-${analyzer.id}`}
                        label={analyzer.label}
                        icon={SafetyIcon}
                    >
                        {cdnFiles.map((file, i) => (
                            <Menu.MenuItem
                                id={`vc-analyze-cdn-${analyzer.id}-${i}`}
                                key={file.url}
                                label={file.fileName}
                                action={() => analyzer.fn(message.id, file.url, file.fileName)}
                            />
                        ))}
                    </Menu.MenuItem>
                );
            }
        }
    }

    if (hasUrls) {
        const primaryUrl = normalUrls[0];
        group.push(
            <Menu.MenuItem
                id="vc-analyze-url-group"
                label="Analyze URL"
                icon={LinkIcon}
            >
                {urlAnalyzers.map(analyzer => {
                    let action: (url: string) => void;
                    if (analyzer.fn) {
                        action = (url: string) => genericAnalyze(message.id, url, analyzer.fn!);
                    } else {
                        action = (url: string) => manualAnalyzeUrls(message, [url]);
                    }

                    return (
                        <Menu.MenuItem
                            id={`vc-analyze-${analyzer.id}`}
                            key={analyzer.id}
                            label={analyzer.label}
                            action={() => action(primaryUrl)}
                        >
                            {normalUrls.length > 1 && normalUrls.map((url, i) => (
                                <Menu.MenuItem
                                    id={`vc-analyze-${analyzer.id}-${i}`}
                                    key={url}
                                    label={truncateUrl(url)}
                                    action={() => action(url)}
                                />
                            ))}
                        </Menu.MenuItem>
                    );
                })}
            </Menu.MenuItem>
        );
    }

    if (hasInvites) {
        const analyzeInvite = async (url: string) => {
            const result = await analyzeDiscordInvite(url);
            if (result) handleAnalysis(message.id, result);
        };

        if (inviteUrls.length === 1) {
            group.push(
                <Menu.MenuItem
                    id="vc-analyze-invite"
                    label="Analyze Discord invite"
                    icon={OpenExternalIcon}
                    action={() => analyzeInvite(inviteUrls[0])}
                />
            );
        } else {
            group.push(
                <Menu.MenuItem
                    id="vc-analyze-invite"
                    label="Analyze Discord invite"
                    icon={OpenExternalIcon}
                >
                    {inviteUrls.map((url, i) => (
                        <Menu.MenuItem
                            id={`vc-analyze-invite-${i}`}
                            key={url}
                            label={truncateUrl(url)}
                            action={() => analyzeInvite(url)}
                        />
                    ))}
                </Menu.MenuItem>
            );
        }
    }

    const modularModules = getModulesSync();
    if (modularModules.length > 0) {
        const analyzeModular = async (module: any, fileUrl: string, fileName: string) => {
            const result = await runModularScan(module, fileUrl, fileName);
            if (result) handleAnalysis(message.id, result, fileUrl);
        };

        group.push(
            <Menu.MenuItem
                id="vc-analyze-modular-group"
                label="Modular Scan"
                icon={SafetyIcon}
            >
                {modularModules.map(module => {
                    const isUrlMatch = module.type === "url" && hasUrls;
                    const isFileMatch = module.type === "file" && hasAttachments;

                    if (!isUrlMatch && !isFileMatch) return null;

                    return (
                        <Menu.MenuItem
                            id={`vc-analyze-modular-${module.id}`}
                            key={module.id}
                            label={module.name}
                            action={() => {
                                if (isUrlMatch) {
                                    analyzeModular(module, urls[0], "");
                                } else {
                                    analyzeModular(module, attachments[0].url, attachments[0].filename);
                                }
                            }}
                        >
                            {isUrlMatch && urls.length > 1 && urls.map((url, i) => (
                                <Menu.MenuItem
                                    id={`vc-analyze-modular-${module.id}-${i}`}
                                    key={url}
                                    label={truncateUrl(url)}
                                    action={() => analyzeModular(module, url, "")}
                                />
                            ))}
                            {isFileMatch && attachments.length > 1 && attachments.map((attachment, i) => (
                                <Menu.MenuItem
                                    id={`vc-analyze-modular-${module.id}-${i}`}
                                    key={attachment.id}
                                    label={attachment.filename}
                                    action={() => analyzeModular(module, attachment.url, attachment.filename)}
                                />
                            ))}
                        </Menu.MenuItem>
                    );
                })}
            </Menu.MenuItem>
        );
    }
};

const userContextPatch: NavContextMenuPatchCallback = (children, { user, id }: { user?: any; id?: string; }) => {
    const userId: string | undefined = user?.id ?? id;
    if (!user && !userId) return;

    if (user && settings.store.enableOsintSearchShortcuts) {
        const links = getUserSearchLinks(user.id);
        children.push(
            <Menu.MenuItem
                id="vc-analyze-search-user"
                label="Search User"
                icon={OpenExternalIcon}
            >
                {links.map(link => (
                    <Menu.MenuItem
                        id={`vc-analyze-search-user-${link.id}`}
                        key={link.id}
                        label={link.label}
                        action={() => openExternal(link.url)}
                    />
                ))}
            </Menu.MenuItem>
        );
    }

    if (settings.store.enableCordCat && userId) {
        const username = user?.username || userId;
        children.push(
            <Menu.MenuItem
                id="vc-analyze-user-cordcat"
                label="Analyze User with CordCat"
                icon={SafetyIcon}
                action={() => analyzeUserWithCordCat(userId, username)}
            />
        );
    }
};

const devContextPatch: NavContextMenuPatchCallback = (children, context: any) => {
    if (!settings.store.enableCordCat) return;

    const userId = extractUserIdFromContext(context);

    if (userId) {
        children.push(
            <Menu.MenuItem
                id="vc-analyze-dev-context-cordcat"
                label="Analyze User with CordCat"
                icon={SafetyIcon}
                action={() => analyzeUserWithCordCat(userId, userId)}
            />
        );
    } else {
        children.push(
            <Menu.MenuItem
                id="vc-analyze-dev-context-cordcat"
                label="Find User by ID (CordCat)"
                icon={SafetyIcon}
                action={openFindUserByIdModal}
            />
        );
    }
};

const guildContextPatch: NavContextMenuPatchCallback = (children, { guild }: { guild: { id: string; }; }) => {
    if (!guild || !settings.store.enableOsintSearchShortcuts) return;

    const group = findGroupChildrenByChildId("privacy", children) ?? children;
    const links = getServerSearchLinks(guild.id);
    group.push(
        <Menu.MenuItem
            id="vc-analyze-search-server"
            label="Search Server"
            icon={OpenExternalIcon}
        >
            {links.map(link => (
                <Menu.MenuItem
                    id={`vc-analyze-search-server-${link.id}`}
                    key={link.id}
                    label={link.label}
                    action={() => openExternal(link.url)}
                />
            ))}
        </Menu.MenuItem>
    );
};

const linkWarnings = new Map<string, () => void>();
const scheduledScrollbackIds = new Set<string>();
const MAX_SCHEDULED_SCROLLBACK = 2000;
let scrollbackQueue: Message[] = [];
let scrollbackTimer: ReturnType<typeof setTimeout> | null = null;

function flushScrollbackQueue() {
    scrollbackTimer = null;
    if (!isLinkProtectionActive() || scrollbackQueue.length === 0) {
        scrollbackQueue = [];
        return;
    }
    if (RuntimeInteractions.isActive()) {
        scrollbackTimer = setTimeout(flushScrollbackQueue, 200);
        return;
    }
    const batch = scrollbackQueue;
    scrollbackQueue = [];
    for (let i = 0; i < batch.length; i++) {
        void autoAnalyzeMessage(batch[i]);
    }
}

function enqueueScrollbackAnalysis(message: Message) {
    if (!isLinkProtectionActive() || scheduledScrollbackIds.has(message.id)) return;
    if (scheduledScrollbackIds.size >= MAX_SCHEDULED_SCROLLBACK) {
        scheduledScrollbackIds.clear();
    }
    scheduledScrollbackIds.add(message.id);
    scrollbackQueue.push(message);
    if (scrollbackTimer === null) {
        scrollbackTimer = setTimeout(flushScrollbackQueue, 150);
    }
}

function cleanupProtection() {
    stopLinkProtection();
    for (const cancel of linkWarnings.values()) cancel();
    linkWarnings.clear();
    clearThreats();
    clearAutoAnalyzeState();
    for (const timer of pendingAnalysis) clearTimeout(timer);
    pendingAnalysis.clear();
    if (scrollbackTimer !== null) {
        clearTimeout(scrollbackTimer);
        scrollbackTimer = null;
    }
    scrollbackQueue = [];
    scheduledScrollbackIds.clear();
}

function handleLinkClick(data: { href: string; }) {
    if (!data?.href || !settings.store.warnOnLinkClick) return false;
    const threat = getLinkThreat(data.href);
    if (!threat) return false;
    if (linkWarnings.has(data.href)) return true;

    return new Promise<boolean>(resolve => {
        let resolved = false;
        let key: string | undefined;
        const done = (block: boolean) => {
            if (resolved) return;
            resolved = true;
            linkWarnings.delete(data.href);
            resolve(block);
        };
        linkWarnings.set(data.href, () => {
            done(true);
            if (key) closeModal(key);
        });
        try {
            key = openModal(props => (
                <ConfirmModal
                    {...props}
                    title={threat.level === "malicious" ? "Malicious Link Detected" : "Suspicious Link Detected"}
                    confirmText="Open Anyway"
                    cancelText="Cancel"
                    onConfirm={() => done(false)}
                    onCancel={() => done(true)}
                >
                    <p>This link has been flagged as <strong>{threat.level}</strong> by vAnalyzer:</p>
                    <code>{data.href}</code>
                    {threat.reasons.map(reason => <p key={reason}>{reason}</p>)}
                </ConfirmModal>
            ), { onCloseCallback: () => done(true) });
        } catch {
            done(true);
        }
    });
}

const SCANNABLE_URL_HINT_RE = /[a-z0-9]\.[a-z]{2}/i;

export default definePlugin({
    id: "vAnalyzer",
    aliases: ["vAnalyzer-main"],
    name: "VAnalyzer",
    description: "Analyze message attachments, trace URLs, check certificates, avoid scams and more.",
    authors: [{ name: "nay-cat", id: 1159977353661919363n }],
    tags: ["Privacy", "Utility"],
    settings,

    async start() {
        startLinkProtection(handleLinkClick);
        await initFilters();
        if (!isLinkProtectionActive()) return;

        const wl = settings.store.customWhitelist;
        if (wl) await setCustomWhitelist(wl.split(",").map(s => s.trim()).filter(Boolean));

        const bl = settings.store.customBlocklist;
        if (bl) await setCustomBlocklist(bl.split(",").map(s => s.trim()).filter(Boolean));
    },

    stop: cleanupProtection,

    handleLinkClick,

    handleFileDownload(url: string) {
        if (!url || !settings.store.warnOnFileDownload) return false;

        const threat = getThreat(url);
        if (!threat) return false;

        return true;
    },

    flux: {
        LOGOUT: cleanupProtection,
        CONNECTION_OPEN() {
            startLinkProtection(handleLinkClick);
        },
        MESSAGE_CREATE({ message, optimistic }: { message: Message; optimistic: boolean; }) {
            if (optimistic || !isLinkProtectionActive()) return;
            if ((message as any).__vaAnalyzed) return;
            if (!message.content && !message.embeds?.length && !message.components?.length && !message.attachments?.length) return;
            (message as any).__vaAnalyzed = true;
            const timer = setTimeout(() => {
                pendingAnalysis.delete(timer);
                if (isLinkProtectionActive()) void autoAnalyzeMessage(message);
            }, 0);
            pendingAnalysis.add(timer);
        }
    },

    contextMenus: {
        "message": messageCtxPatch,
        "user-context": userContextPatch,
        "user-profile-actions": userContextPatch,
        "user-profile-overflow-menu": userContextPatch,
        "unknown-user-context": devContextPatch,
        "dev-context": devContextPatch,
        "guild-context": guildContextPatch,
        "guild-header-popout": guildContextPatch
    },

    shouldRenderMessageAccessory({ message }) {
        if (!message) return false;
        if (hasAnalysisResult(message.id)) return true;

        if (isLinkProtectionActive() && !scheduledScrollbackIds.has(message.id)) {
            const hasScanTarget = !!(message.attachments?.length || message.embeds?.length || message.components?.length)
                || (typeof message.content === "string" && message.content.length >= 4 && SCANNABLE_URL_HINT_RE.test(message.content));
            if (hasScanTarget) enqueueScrollbackAnalysis(message);
        }
        return false;
    },

    renderMessageAccessory: props => <AnalysisAccessory message={props.message} />,
});
