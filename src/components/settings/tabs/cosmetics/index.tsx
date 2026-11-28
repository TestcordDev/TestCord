/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./cosmeticsTab.css";

import { SettingsStore, useSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Divider } from "@components/Divider";
import { FormSwitch } from "@components/FormSwitch";
import { Heading } from "@components/Heading";
import { Notice } from "@components/Notice";
import { Paragraph } from "@components/Paragraph";
import { SettingsTab, wrapTab } from "@components/settings/tabs/BaseTab";
import { authorizeLayoutOwner } from "@plugins/_api/badges/BadgeLayoutEditor";
import { restoreOwnerSessions } from "@plugins/_api/badges/ownerSessions";
import { LayoutAuthorizationUnavailable } from "@plugins/_api/badges/personalLayouts";
import { runDiscordBotOAuth } from "@plugins/_api/badges/UserBadgeAuthModal";
import {
    colorIntToHex,
    type CosmeticCategoryKey,
    type CosmeticSelection,
    DEFAULT_COSMETIC_SELECTION,
    type DetectedLocalCosmetics,
    filterCosmeticsBySelection,
    hasAnySharedCosmetic,
    type PersonalProfileCosmetics,
    withAvatarPalette,
} from "@plugins/_api/cosmetics/cosmeticsModel";
import {
    deleteSharedProfileCosmetics,
    detectLocalCosmetics,
    emitCosmeticsChange,
    getCosmeticsOwnerId,
    getSyncedProfileCosmetics,
    hasCosmeticsAuthorization,
    publishProfileCosmetics,
    refreshProfileCosmeticsForUser,
    subscribeCosmetics,
} from "@plugins/_api/cosmetics/personalCosmetics";
import { fontMap } from "@testcordplugins/NameStyleChanger";
import { fetchUserProfile } from "@utils/discord";
import { Margins } from "@utils/margins";
import { useAwaiter } from "@utils/react";
import { AuthenticationStore, DisplayProfileUtils, ImageUtils, React, showToast, Toasts, useEffect, useMemo, UserProfileStore, UserStore, useState, useStateFromStores } from "@webpack/common";
import type { CSSProperties } from "react";

interface CategoryDescriptor {
    key: CosmeticCategoryKey;
    title: string;
    description: string;
    emptyDescription?: string;
    available: (detected: DetectedLocalCosmetics) => boolean;
    summarize: (detected: DetectedLocalCosmetics) => string;
}

const CATEGORIES: CategoryDescriptor[] = [
    {
        key: "theme",
        title: "Profile Theme & Accent Color",
        description: "Profile theme and accent colors. If none are set, Testcord can use the palette Discord generates from your avatar.",
        emptyDescription: "No profile palette detected. Choose Use in Testcord Cosmetics in FakeProfileThemes, or set profile colors in FakeUserSwitcher.",
        available: d => Boolean(d.cosmetics.themeColors || d.cosmetics.accentColor !== undefined),
        summarize: d => {
            const c = d.cosmetics;
            const parts: string[] = [];
            if (c.themeColors) {
                parts.push(`Theme: ${colorIntToHex(c.themeColors[0])} → ${colorIntToHex(c.themeColors[1])}`);
            }
            if (c.accentColor !== undefined) {
                parts.push(`Accent: ${colorIntToHex(c.accentColor)}`);
            }
            return parts.join(" · ");
        },
    },
    {
        key: "banner",
        title: "Profile Banner",
        description: "Custom HTTPS profile banner URL or uploaded local image.",
        available: d => Boolean(d.cosmetics.banner || d.pendingBannerDataUrl),
        summarize: d => {
            if (d.pendingBannerDataUrl) {
                return "Uploaded local image (will auto-compress on share)";
            }
            if (d.cosmetics.banner?.startsWith("data:")) {
                return "Uploaded local image (ready to share)";
            }
            return d.cosmetics.banner ?? "";
        },
    },
    {
        key: "avatarDecoration",
        title: "Avatar Decoration",
        description: "Spoofed Discord avatar decoration ring.",
        available: d => Boolean(d.cosmetics.avatarDecoration),
        summarize: d => d.cosmetics.avatarDecoration
            ? `Asset: ${d.cosmetics.avatarDecoration.asset}${d.cosmetics.avatarDecoration.animated ? " (animated)" : ""}`
            : "",
    },
    {
        key: "nameplate",
        title: "Nameplate",
        description: "Spoofed profile / member list nameplate.",
        available: d => Boolean(d.cosmetics.nameplate),
        summarize: d => d.cosmetics.nameplate
            ? [d.cosmetics.nameplate.label || d.cosmetics.nameplate.asset, d.cosmetics.nameplate.palette ? `palette: ${d.cosmetics.nameplate.palette}` : ""].filter(Boolean).join(" ? ")
            : "",
    },
    {
        key: "profileEffect",
        title: "Profile Effect",
        description: "Spoofed animated profile effect overlay.",
        available: d => Boolean(d.cosmetics.profileEffect),
        summarize: d => d.cosmetics.profileEffect
            ? [d.cosmetics.profileEffect.title || d.cosmetics.profileEffect.skuId, d.cosmetics.profileEffect.effects?.length ? `${d.cosmetics.profileEffect.effects.length} layer(s)` : ""].filter(Boolean).join(" ? ")
            : "",
    },
    {
        key: "profileFrame",
        title: "Profile Frame",
        description: "Spoofed decorative profile frame.",
        available: d => Boolean(d.cosmetics.profileFrame),
        summarize: d => d.cosmetics.profileFrame
            ? [d.cosmetics.profileFrame.label || d.cosmetics.profileFrame.skuId, d.cosmetics.profileFrame.layers?.length ? `${d.cosmetics.profileFrame.layers.length} layer(s)` : ""].filter(Boolean).join(" ? ")
            : "",
    },
    {
        key: "nameStyle",
        title: "Name Style (NameStyleChanger & TestcordCosmetics)",
        description: "Display name font, effect, and custom colors from NameStyleChanger, plus chat/member-list gradient colors from TestcordCosmetics.",
        available: d => Boolean(d.cosmetics.nameStyle),
        summarize: d => {
            const ns = d.cosmetics.nameStyle;
            if (!ns) return "";
            const parts: string[] = [];
            if (ns.font) parts.push(`Font: ${ns.font}`);
            if (ns.effect) parts.push(`Effect: ${ns.effect}`);
            if (ns.colors?.length) parts.push(`Colors: ${ns.colors.map(colorIntToHex).join(" ? ")}`);
            if (ns.chatColor1) {
                parts.push(`Chat: ${ns.chatColor1}${ns.chatColor2 ? ` ? ${ns.chatColor2}` : ""}`);
            }
            return parts.join(" ? ");
        },
    },
];

function buildPreviewNameStyle(cosmetics: PersonalProfileCosmetics | null): CSSProperties {
    const ns = cosmetics?.nameStyle;
    if (!ns) return {};
    const style: CSSProperties = {};
    if (ns.font && fontMap[ns.font]) {
        style.fontFamily = fontMap[ns.font];
    }
    if (ns.chatColor1 && ns.chatColor2) {
        style.backgroundImage = `linear-gradient(90deg, ${ns.chatColor1}, ${ns.chatColor2})`;
        style.WebkitBackgroundClip = "text";
        style.backgroundClip = "text";
        style.color = "transparent";
    } else if (ns.chatColor1) {
        style.color = ns.chatColor1;
    } else if (ns.colors && ns.colors.length >= 2) {
        style.backgroundImage = `linear-gradient(90deg, ${colorIntToHex(ns.colors[0])}, ${colorIntToHex(ns.colors[1])})`;
        style.WebkitBackgroundClip = "text";
        style.backgroundClip = "text";
        style.color = "transparent";
    } else if (ns.colors && ns.colors.length === 1) {
        style.color = colorIntToHex(ns.colors[0]);
    }
    if (ns.effect === "neon" || ns.effect === "glow") {
        const glowColor = ns.colors?.[0] !== undefined ? colorIntToHex(ns.colors[0]) : "#8855ff";
        style.textShadow = `0 0 10px ${glowColor}`;
    }
    return style;
}

async function authorizeCosmeticsOwner(userId: string): Promise<void> {
    await restoreOwnerSessions(userId);
    if (userId !== getCosmeticsOwnerId()) throw new Error("Your Discord account changed. Reopen Testcord Cosmetics.");
    if (hasCosmeticsAuthorization(userId)) return;
    try {
        await authorizeLayoutOwner(userId);
    } catch (error) {
        if (!(error instanceof LayoutAuthorizationUnavailable)) throw error;
        await runDiscordBotOAuth(userId);
    }
    if (!hasCosmeticsAuthorization(userId)) throw new Error("Testcord could not verify your Discord authorization. Try again.");
}

function TestcordCosmeticsTab() {
    const settings = useSettings([
        "plugins.TestcordHelper.showSharedProfileCosmetics",
        "plugins.TestcordHelper.showSharedNameStyles",
    ]);
    const helperSettings = settings.plugins.TestcordHelper;

    const [localCosmetics, setDetected] = useState(() => detectLocalCosmetics());
    const [selection, setSelection] = useState<CosmeticSelection>({ ...DEFAULT_COSMETIC_SELECTION });
    const [, setTick] = useState(0);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState<{ error: boolean; text: string; } | null>(null);

    const ownerId = useStateFromStores([AuthenticationStore, UserStore], getCosmeticsOwnerId);
    const synced = ownerId ? getSyncedProfileCosmetics(ownerId) : undefined;
    const isAuthorized = ownerId ? hasCosmeticsAuthorization(ownerId) : false;
    const [, , restoringAuthorization] = useAwaiter(async () => {
        if (ownerId && !hasCosmeticsAuthorization(ownerId)) await restoreOwnerSessions(ownerId);
    }, { fallbackValue: undefined, deps: [ownerId] });
    const checkingAuthorization = Boolean(ownerId && restoringAuthorization);
    const currentUser = UserStore.getCurrentUser();
    const { themeColors, accentColor } = localCosmetics.cosmetics;
    const paletteAvatarUrl = currentUser && currentUser.id === ownerId && !localCosmetics.isFakeIdentityActive
        && !themeColors && accentColor === undefined && DisplayProfileUtils.getDisplayProfile(ownerId)?.canEditThemes
        ? currentUser.getAvatarURL(undefined, 80)
        : undefined;
    const [avatarPalette] = useAwaiter(async () => {
        if (!paletteAvatarUrl) return null;
        const colors: unknown = await ImageUtils.extractColors?.(paletteAvatarUrl);
        return { ownerId, url: paletteAvatarUrl, colors };
    }, { fallbackValue: null, deps: [ownerId, paletteAvatarUrl] });
    const detected = useMemo(() => avatarPalette?.ownerId === ownerId && avatarPalette.url === paletteAvatarUrl
        ? withAvatarPalette(localCosmetics, avatarPalette.colors)
        : localCosmetics, [localCosmetics, avatarPalette, ownerId, paletteAvatarUrl]);

    useEffect(() => {
        const onStoreOrCosmeticsChange = () => {
            setDetected(detectLocalCosmetics());
            setTick(t => t + 1);
        };

        const unsubscribe = subscribeCosmetics(onStoreOrCosmeticsChange);
        SettingsStore.addPrefixChangeListener("plugins.FakeProfileThemes", onStoreOrCosmeticsChange);
        UserProfileStore?.addChangeListener?.(onStoreOrCosmeticsChange);
        UserStore?.addChangeListener?.(onStoreOrCosmeticsChange);

        if (ownerId) {
            // Hydrate UserProfileStore for the real account so real/patched themeColors, banner, effects, and frames are detected even before opening the user popout.
            void fetchUserProfile(ownerId)
                .then(() => setDetected(detectLocalCosmetics()))
                .catch(() => { });
            void refreshProfileCosmeticsForUser(ownerId).catch(() => { });
        }

        return () => {
            unsubscribe();
            SettingsStore.removePrefixChangeListener("plugins.FakeProfileThemes", onStoreOrCosmeticsChange);
            UserProfileStore?.removeChangeListener?.(onStoreOrCosmeticsChange);
            UserStore?.removeChangeListener?.(onStoreOrCosmeticsChange);
        };
    }, [ownerId]);

    const selectedCosmetics = useMemo(
        () => filterCosmeticsBySelection(detected.cosmetics, selection),
        [detected.cosmetics, selection]
    );

    const selectedPendingBanner = selection.banner && !selectedCosmetics?.banner
        ? detected.pendingBannerDataUrl
        : undefined;

    const hasSelectedAnything = Boolean(selectedCosmetics || selectedPendingBanner);

    const previewCosmetics = useMemo<PersonalProfileCosmetics | null>(() => {
        if (hasSelectedAnything) {
            return {
                ...(selectedCosmetics ?? { version: 1 }),
                ...(selectedPendingBanner ? { banner: selectedPendingBanner } : {}),
            };
        }
        return synced?.cosmetics ?? null;
    }, [hasSelectedAnything, selectedCosmetics, selectedPendingBanner, synced]);

    const displayName = currentUser?.globalName || currentUser?.username || "Your Account";
    const avatarUrl = (currentUser as any)?.getAvatarURL?.(undefined, 80, true)
        ?? "https://cdn.discordapp.com/embed/avatars/0.png";

    const previewBannerStyle: CSSProperties = useMemo(() => {
        if (previewCosmetics?.banner) {
            return { backgroundImage: `url("${previewCosmetics.banner}")` };
        }
        if (previewCosmetics?.themeColors) {
            return {
                backgroundImage: `linear-gradient(135deg, ${colorIntToHex(previewCosmetics.themeColors[0])}, ${colorIntToHex(previewCosmetics.themeColors[1])})`
            };
        }
        if (previewCosmetics?.accentColor !== undefined) {
            return { backgroundColor: colorIntToHex(previewCosmetics.accentColor) };
        }
        return { backgroundImage: "linear-gradient(135deg, #5865f2, #3b429f)" };
    }, [previewCosmetics]);

    const previewShellStyle: CSSProperties = useMemo(() => {
        if (previewCosmetics?.themeColors) {
            return {
                borderColor: colorIntToHex(previewCosmetics.themeColors[0]),
                backgroundImage: `linear-gradient(180deg, ${colorIntToHex(previewCosmetics.themeColors[0])}, ${colorIntToHex(previewCosmetics.themeColors[1])})`
            };
        }
        return {};
    }, [previewCosmetics]);

    const previewDecoUrl = previewCosmetics?.avatarDecoration
        ? `https://cdn.discordapp.com/avatar-decoration-presets/${previewCosmetics.avatarDecoration.asset}.png?passthrough=${previewCosmetics.avatarDecoration.asset.startsWith("a_") ? "true" : "false"}`
        : null;

    async function runAction(action: () => Promise<string>) {
        if (busy) return;
        setBusy(true);
        setStatus(null);
        try {
            const msg = await action();
            setStatus({ error: false, text: msg });
            showToast(msg, Toasts.Type.SUCCESS);
        } catch (error) {
            const msg = error instanceof Error ? error.message : "Action failed. Try again.";
            setStatus({ error: true, text: msg });
            showToast(msg, Toasts.Type.FAILURE);
        } finally {
            setBusy(false);
            setTick(t => t + 1);
        }
    }

    async function handleRefreshDetected() {
        if (ownerId) {
            try {
                await fetchUserProfile(ownerId, undefined, false);
            } catch {
                // ignore transient profile fetch failures and still re-read local plugin settings
            }
        }
        setDetected(detectLocalCosmetics());
        setStatus({ error: false, text: "Refreshed detected local cosmetics." });
    }

    async function handleAuthorize() {
        if (!ownerId) {
            setStatus({ error: true, text: "Sign in to Discord before authorizing your account." });
            return;
        }
        await runAction(async () => {
            await authorizeCosmeticsOwner(ownerId);
            return "Discord account authorized for Testcord Cosmetics sharing.";
        });
    }

    async function handleShare() {
        if (!ownerId) {
            setStatus({ error: true, text: "Sign in to Discord before sharing cosmetics." });
            return;
        }
        if (!hasSelectedAnything) {
            setStatus({ error: true, text: "Enable at least one detected cosmetic item above to share." });
            return;
        }
        await runAction(async () => {
            await authorizeCosmeticsOwner(ownerId);
            const currentRev = getSyncedProfileCosmetics(ownerId)?.revision ?? 0;
            const payloadBase: PersonalProfileCosmetics = selectedCosmetics ?? { version: 1 };
            await publishProfileCosmetics(ownerId, payloadBase, currentRev, selectedPendingBanner);
            return "Shared your selected cosmetics with other Testcord users!";
        });
    }

    async function handleSyncFromServer() {
        if (!ownerId) return;
        await runAction(async () => {
            await refreshProfileCosmeticsForUser(ownerId);
            const loaded = getSyncedProfileCosmetics(ownerId);
            return loaded
                ? `Synced shared cosmetics from server (revision #${loaded.revision}).`
                : "No shared cosmetics are currently saved on the server for your account.";
        });
    }

    async function handleStopSharing() {
        if (!ownerId) return;
        const currentRev = getSyncedProfileCosmetics(ownerId)?.revision ?? 0;
        if (currentRev <= 0) return;
        await runAction(async () => {
            await authorizeCosmeticsOwner(ownerId);
            await deleteSharedProfileCosmetics(ownerId, currentRev);
            return "Removed your shared cosmetics from the Testcord server.";
        });
    }

    return (
        <SettingsTab>
            <Heading tag="h2" className={Margins.bottom8}>
                Testcord Cosmetics Sharing
            </Heading>
            <Paragraph className={Margins.bottom16}>
                Share locally spoofed profile themes, banners, avatar decorations, nameplates, effects, frames (from FakeUserSwitcher, CustomProfile, FakeUserProfile, FakeProfile, or FakeProfileThemes), and display name styles (from NameStyleChanger &amp; TestcordCosmetics) end-to-end encrypted with other Testcord users.
            </Paragraph>

            {detected.isFakeIdentityActive && (
                <Notice.Warning className={Margins.bottom16} style={{ width: "100%" }}>
                    A FakeUserSwitcher identity is currently active. Cosmetics are always published to your real Discord account ({ownerId || "unknown"}), never to a spoofed target account.
                </Notice.Warning>
            )}

            <div className="vc-cosmetics-card">
                <div className="vc-cosmetics-headerRow">
                    <div>
                        <div className="vc-cosmetics-rowTitle">Account Authorization &amp; Sync Status</div>
                        <div className="vc-cosmetics-rowDetail">
                            {synced
                                ? `Currently sharing cosmetics on api.testcord.dev (revision #${synced.revision}).`
                                : "You are not currently sharing cosmetics on the Testcord API."}
                        </div>
                    </div>
                    <span className={`vc-cosmetics-statusPill ${isAuthorized ? "vc-cosmetics-statusPill-ok" : "vc-cosmetics-statusPill-muted"}`}>
                        {isAuthorized ? "Authorized" : checkingAuthorization ? "Checking Authorization…" : "Not Authorized"}
                    </span>
                </div>
                {!isAuthorized && !checkingAuthorization && (
                    <div className={Margins.top8}>
                        <Button
                            variant="secondary"
                            size="small"
                            disabled={busy || !ownerId}
                            onClick={() => void handleAuthorize()}
                        >
                            Authorize Discord Account
                        </Button>
                    </div>
                )}
            </div>

            <Divider className={Margins.top20} />

            <Heading tag="h2" className={Margins.top20}>
                Preview ({hasSelectedAnything ? "Selected to Share" : synced ? "Currently Shared on Server" : "Default"})
            </Heading>
            <Paragraph className={Margins.bottom16}>
                Live preview of how other Testcord users will see your shared cosmetics and name style.
            </Paragraph>

            <div className="vc-cosmetics-previewShell" style={previewShellStyle}>
                <div className="vc-cosmetics-previewBanner" style={previewBannerStyle} />
                <div className="vc-cosmetics-previewBody">
                    <div className="vc-cosmetics-previewIdentity">
                        <div className="vc-cosmetics-avatarWrap">
                            <img className="vc-cosmetics-avatar" src={avatarUrl} alt="" />
                            {previewDecoUrl && (
                                <img className="vc-cosmetics-avatarDeco" src={previewDecoUrl} alt="" />
                            )}
                        </div>
                        <div>
                            <div className="vc-cosmetics-previewName" style={buildPreviewNameStyle(previewCosmetics)}>
                                {displayName}
                            </div>
                            <div className="vc-cosmetics-previewMeta">
                                {previewCosmetics?.themeColors && (
                                    <span className="vc-cosmetics-chip">
                                        <span className="vc-cosmetics-swatch" style={{ background: colorIntToHex(previewCosmetics.themeColors[0]) }} />
                                        <span className="vc-cosmetics-swatch" style={{ background: colorIntToHex(previewCosmetics.themeColors[1]) }} />
                                        Theme Gradient
                                    </span>
                                )}
                                {previewCosmetics?.banner && (
                                    <span className="vc-cosmetics-chip">
                                        {selectedPendingBanner ? "Uploaded Banner" : "Banner"}
                                    </span>
                                )}
                                {previewCosmetics?.nameplate && (
                                    <span className="vc-cosmetics-chip">
                                        Nameplate: {previewCosmetics.nameplate.label || previewCosmetics.nameplate.asset}
                                    </span>
                                )}
                                {previewCosmetics?.profileEffect && (
                                    <span className="vc-cosmetics-chip">
                                        Effect: {previewCosmetics.profileEffect.title || previewCosmetics.profileEffect.skuId}
                                    </span>
                                )}
                                {previewCosmetics?.profileFrame && (
                                    <span className="vc-cosmetics-chip">
                                        Frame: {previewCosmetics.profileFrame.label || previewCosmetics.profileFrame.skuId}
                                    </span>
                                )}
                                {previewCosmetics?.nameStyle && (
                                    <span className="vc-cosmetics-chip">
                                        Name Style: {[previewCosmetics.nameStyle.font, previewCosmetics.nameStyle.effect].filter(Boolean).join(" / ") || "Custom Colors"}
                                    </span>
                                )}
                                {!hasAnySharedCosmetic(previewCosmetics) && (
                                    <span className="vc-cosmetics-chip">No cosmetics detected yet</span>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <Divider className={Margins.top20} />

            <Heading tag="h2" className={Margins.top20}>
                Detected Local Cosmetics
            </Heading>
            <Paragraph className={Margins.bottom16}>
                Choose which locally spoofed cosmetic categories to include when sharing to api.testcord.dev.
            </Paragraph>

            {detected.notes.map((note, index) => (
                <Notice.Info key={`note-${index}`} className={Margins.bottom16} style={{ width: "100%" }}>
                    {note}
                </Notice.Info>
            ))}

            {detected.warnings.map((warning, index) => (
                <Notice.Warning key={`warn-${index}`} className={Margins.bottom16} style={{ width: "100%" }}>
                    {warning}
                </Notice.Warning>
            ))}

            <div className="vc-cosmetics-list">
                {CATEGORIES.map(category => {
                    const available = category.available(detected);
                    const source = detected.sources[category.key];
                    const summary = available ? category.summarize(detected) : category.emptyDescription ?? "Not currently detected on your local profile.";
                    return (
                        <div
                            key={category.key}
                            className={`vc-cosmetics-row${available ? "" : " vc-cosmetics-row-empty"}`}
                        >
                            <div className="vc-cosmetics-rowInfo">
                                <div className="vc-cosmetics-rowTitleLine">
                                    <span className="vc-cosmetics-rowTitle">{category.title}</span>
                                    {source && (
                                        <span className="vc-cosmetics-sourceBadge">{source}</span>
                                    )}
                                </div>
                                <div className="vc-cosmetics-rowDetail">{summary}</div>
                            </div>
                            <FormSwitch
                                title=""
                                value={available && selection[category.key]}
                                disabled={!available || busy}
                                hideBorder
                                onChange={val => setSelection(prev => ({ ...prev, [category.key]: val }))}
                            />
                        </div>
                    );
                })}
            </div>

            <div className={`vc-cosmetics-actions ${Margins.top16}`}>
                <Button
                    variant="primary"
                    size="small"
                    disabled={busy || !hasSelectedAnything || !ownerId}
                    onClick={() => void handleShare()}
                >
                    {synced ? "Update Shared Cosmetics" : "Share Cosmetics"}
                </Button>
                <Button
                    variant="secondary"
                    size="small"
                    disabled={busy}
                    onClick={() => void handleRefreshDetected()}
                >
                    Refresh Detected
                </Button>
                <Button
                    variant="secondary"
                    size="small"
                    disabled={busy || !ownerId}
                    onClick={() => void handleSyncFromServer()}
                >
                    Sync from Server
                </Button>
                {synced && (
                    <Button
                        variant="dangerPrimary"
                        size="small"
                        disabled={busy || !ownerId}
                        onClick={() => void handleStopSharing()}
                    >
                        Stop Sharing
                    </Button>
                )}
            </div>

            {status && (
                <div className={`vc-cosmetics-status ${status.error ? "vc-cosmetics-status-error" : "vc-cosmetics-status-success"}`}>
                    {status.text}
                </div>
            )}

            <Divider className={Margins.top20} />

            <Heading tag="h2" className={Margins.top20}>
                Display Options
            </Heading>
            <Paragraph className={Margins.bottom16}>
                Control whether you see shared cosmetics and name styles published by other Testcord users. This does not affect your own local overrides.
            </Paragraph>

            <FormSwitch
                title="Shared Profile Cosmetics"
                description="Show shared profile themes, banners, avatar decorations, nameplates, profile effects, and profile frames from other Testcord users."
                value={helperSettings.showSharedProfileCosmetics ?? true}
                hideBorder
                onChange={v => {
                    helperSettings.showSharedProfileCosmetics = v;
                    emitCosmeticsChange();
                }}
            />

            <FormSwitch
                title="Shared Name Styles"
                description="Show shared NameStyleChanger fonts, effects, and colors (and TestcordCosmetics username colors) from other Testcord users."
                value={helperSettings.showSharedNameStyles ?? true}
                hideBorder
                onChange={v => {
                    helperSettings.showSharedNameStyles = v;
                    emitCosmeticsChange();
                }}
            />
        </SettingsTab>
    );
}

export default wrapTab(TestcordCosmeticsTab, "Testcord Cosmetics");
