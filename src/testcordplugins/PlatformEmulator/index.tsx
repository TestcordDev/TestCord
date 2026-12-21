/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { sendBotMessage } from "@api/Commands/commandHelpers";
import { definePluginSettings } from "@api/Settings";
import { Button } from "@components/Button";
import { Card } from "@components/Card";
import { Flex } from "@components/Flex";
import { Heading } from "@components/Heading";
import { Notice } from "@components/Notice";
import { Paragraph } from "@components/Paragraph";
import { TestcordDevs } from "@utils/constants";
import { Logger } from "@utils/Logger";
import definePlugin, { OptionType, type PluginNative, StartAt } from "@utils/types";
import {
    ConnectedAccountsStore,
    SelfPresenceStore,
    showToast,
    TextInput,
    Toasts,
    useEffect,
    UserStore,
    useState,
} from "@webpack/common";

import {
    applyPlatformProperties,
    CONSOLE_SIDECAR_PLATFORMS,
    DESKTOP_PLATFORMS,
    type DesktopPlatform,
    isSidecarPlatform,
    type MainClientPlatform,
    MOBILE_SIDECAR_PLATFORMS,
    normalizePlatformKey,
    parseConfiguredSidecarSet,
    PLATFORM_INFOS,
    type PlatformKey,
    resolveMainClientPlatform,
    serializeConfiguredSidecarSet,
    shouldAvoidNativeZstd,
    shouldUseJsonGatewayEncoding,
    SIDECAR_PROFILES,
    type SidecarPlatform,
    type SidecarPresence,
    type SidecarPresenceActivity,
    type SidecarStatusSnapshot,
    usesSuperPropertiesSync,
    type VaultPlatformSummary,
} from "./profiles";

const logger = new Logger("PlatformEmulator");

const Native = (typeof IS_DISCORD_DESKTOP !== "undefined" && IS_DISCORD_DESKTOP && typeof VencordNative !== "undefined")
    ? (VencordNative.pluginHelpers?.PlatformEmulator as PluginNative<typeof import("./native")> | undefined)
    : undefined;

let fastConnectTrapInstalled = false;
let lastPresenceSignature = "";

interface BootSnapshot {
    platform: PlatformKey;
    mainPlatform: MainClientPlatform;
    aggressiveSpoofing: boolean;
    aggressiveLevel: string;
}

let bootSnapshot: BootSnapshot | null = null;

function detectHostPlatform(): DesktopPlatform | "web" {
    if (typeof IS_WEB !== "undefined" && IS_WEB) return "web";
    const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
    const plat = typeof navigator !== "undefined" ? navigator.platform : "";
    const probe = `${ua} ${plat}`;
    if (/Windows|Win32|Win64/i.test(probe)) return "windows";
    if (/Macintosh|Mac OS X|MacIntel/i.test(probe)) return "macos";
    if (/Linux|X11/i.test(probe)) return "linux";
    return "windows";
}

function readCurrentPresence(): SidecarPresence {
    try {
        const local = SelfPresenceStore?.getLocalPresence?.();
        const rawStatus = local?.status ?? SelfPresenceStore?.getStatus?.() ?? "online";
        const status: SidecarPresence["status"] =
            rawStatus === "idle" || rawStatus === "dnd" || rawStatus === "invisible"
                ? rawStatus
                : "online";
        const rawActivities = Array.isArray(local?.activities) ? local.activities : [];
        const activities: SidecarPresenceActivity[] = rawActivities
            .filter(a => a && typeof a.name === "string" && typeof a.type === "number")
            .slice(0, 4)
            .map(a => ({
                name: a.name,
                type: a.type,
                ...(a.url ? { url: a.url } : {}),
                ...(a.state ? { state: a.state } : {}),
                ...(a.details ? { details: a.details } : {}),
                ...(a.application_id ? { application_id: a.application_id } : {}),
                ...(a.timestamps ? { timestamps: a.timestamps } : {}),
                ...(a.assets ? { assets: a.assets } : {}),
            }));

        return {
            status,
            since: typeof local?.since === "number" ? local.since : 0,
            activities,
            afk: Boolean(local?.afk),
        };
    } catch {
        return { status: "online", since: 0, activities: [], afk: false };
    }
}

function getLinkedConsoleConnections(): { playstation: string | null; xbox: string | null; } {
    try {
        const accounts = ConnectedAccountsStore?.getAccounts?.() ?? [];
        const ps = accounts.find(a => a?.type === "playstation" || a?.type === "playstation-stg");
        const xb = accounts.find(a => a?.type === "xbox");
        return {
            playstation: ps ? (ps.name || ps.id || "Linked") : null,
            xbox: xb ? (xb.name || xb.id || "Linked") : null,
        };
    } catch {
        return { playstation: null, xbox: null };
    }
}

function SidecarTokenManager() {
    const selectedRaw = settings.use(["plateforme"]).plateforme;
    const selectedPlatform = normalizePlatformKey(selectedRaw);
    const [status, setStatus] = useState<SidecarStatusSnapshot | null>(null);
    const [vaultList, setVaultList] = useState<VaultPlatformSummary[]>([]);
    const [activeTab, setActiveTab] = useState<"login" | "token">("login");
    const [loginInput, setLoginInput] = useState("");
    const [passwordInput, setPasswordInput] = useState("");
    const [mfaTicket, setMfaTicket] = useState<string | null>(null);
    const [mfaFingerprint, setMfaFingerprint] = useState<string | undefined>(undefined);
    const [mfaCode, setMfaCode] = useState("");
    const [tokenInput, setTokenInput] = useState("");
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState<{ kind: "info" | "ok" | "err"; text: string; } | null>(null);

    const sidecarTarget: SidecarPlatform | null = isSidecarPlatform(selectedPlatform) ? selectedPlatform : null;
    const profile = sidecarTarget ? SIDECAR_PROFILES[sidecarTarget] : null;
    const savedEntry = sidecarTarget ? vaultList.find(v => v.platform === sidecarTarget) ?? null : null;
    const linkedConsoles = getLinkedConsoleConnections();
    const currentUser = (() => {
        try { return UserStore?.getCurrentUser?.(); } catch { return null; }
    })();

    const refreshNativeState = async () => {
        if (!Native) return;
        try {
            const [nextStatus, nextVault] = await Promise.all([
                Native.getSidecarStatus(),
                Native.getVaultSummary(),
            ]);
            setStatus(nextStatus);
            setVaultList(nextVault);
            syncConfiguredFlagFromVault(nextVault);
        } catch { /* ignore */ }
    };

    useEffect(() => {
        if (profile && !profile.supportsPasswordLogin) {
            setActiveTab("token");
        }
        setMfaTicket(null);
        setMfaCode("");
        setFeedback(null);
        void refreshNativeState();
    }, [sidecarTarget]);

    useEffect(() => {
        if (!Native || !sidecarTarget) return;
        const timer = setInterval(() => { void refreshNativeState(); }, 2500);
        return () => clearInterval(timer);
    }, [sidecarTarget]);

    if (!Native) {
        return (
            <Notice.Info>
                The isolated sidecar Gateway and platform token validator require the Testcord Desktop app. On Web, Desktop/Web platform profiles work directly.
            </Notice.Info>
        );
    }

    if (!sidecarTarget || !profile) {
        return (
            <Notice.Info>
                Selected platform ({selectedPlatform === "native" ? "Native" : PLATFORM_INFOS[selectedPlatform].label}) runs directly through the main Chromium client — no separate platform token is needed. Select Android, iOS, VR, Xbox, or PlayStation above to configure a validated sidecar session.
            </Notice.Info>
        );
    }

    const handleMintLogin = async () => {
        if (busy) return;
        setBusy(true);
        setFeedback(null);
        try {
            const res = await Native.loginForPlatform(sidecarTarget, loginInput, passwordInput);
            if (res.status === "mfa_required" && res.ticket) {
                setMfaTicket(res.ticket);
                setMfaFingerprint(res.fingerprint);
                setFeedback({ kind: "info", text: res.message ?? "Enter your 6-digit 2FA / authenticator code below." });
            } else if (res.status === "authenticated") {
                setPasswordInput("");
                setMfaTicket(null);
                setMfaCode("");
                await refreshNativeState();
                await Native.connectSidecar(sidecarTarget, readCurrentPresence());
                await refreshNativeState();
                const restartHint = profile.requiresMainWebForIcon
                    ? " Restart Discord once so the main client switches to Web (Chrome) and stops hiding the green phone icon."
                    : " Sidecar Gateway is connecting now — no restart needed!";
                setFeedback({
                    kind: "ok",
                    text: `Validated ${profile.label} session for ${res.username ?? res.userId ?? "your account"}.${restartHint}`,
                });
            } else if (res.status === "captcha_required") {
                setActiveTab("token");
                setFeedback({
                    kind: "err",
                    text: res.message ?? "Discord requested hCaptcha for password login. Switch to \"Validate Token\" and paste a token from your mobile/VR session.",
                });
            } else {
                setFeedback({ kind: "err", text: res.message ?? "Login failed." });
            }
        } catch (err: any) {
            setFeedback({ kind: "err", text: err?.message ?? "Failed to contact native login helper." });
        } finally {
            setBusy(false);
        }
    };

    const handleSubmitMfa = async () => {
        if (busy || !mfaTicket) return;
        setBusy(true);
        setFeedback(null);
        try {
            const res = await Native.submitPlatformMfa(sidecarTarget, mfaTicket, mfaCode, mfaFingerprint);
            if (res.status === "authenticated") {
                setPasswordInput("");
                setMfaTicket(null);
                setMfaCode("");
                await refreshNativeState();
                await Native.connectSidecar(sidecarTarget, readCurrentPresence());
                await refreshNativeState();
                const restartHint = profile.requiresMainWebForIcon
                    ? " Restart Discord once so the main client switches to Web (Chrome) and shows the mobile icon."
                    : " Sidecar Gateway is connecting now!";
                setFeedback({
                    kind: "ok",
                    text: `2FA verified & ${profile.label} session saved for ${res.username ?? res.userId ?? "your account"}.${restartHint}`,
                });
            } else {
                setFeedback({ kind: "err", text: res.message ?? "2FA verification failed." });
            }
        } catch (err: any) {
            setFeedback({ kind: "err", text: err?.message ?? "MFA request failed." });
        } finally {
            setBusy(false);
        }
    };

    const handleValidateToken = async () => {
        if (busy) return;
        setBusy(true);
        setFeedback(null);
        try {
            const res = await Native.validateAndSaveToken(sidecarTarget, tokenInput);
            if (!res.ok) {
                setFeedback({ kind: "err", text: res.error ?? "Token validation failed." });
                return;
            }
            setTokenInput("");
            await refreshNativeState();
            await Native.connectSidecar(sidecarTarget, readCurrentPresence());
            await refreshNativeState();

            const mismatchWarn = currentUser?.id && res.userId && res.userId !== currentUser.id
                ? ` Warning: this token belongs to ${res.username ?? res.userId}, not your currently signed-in account (${currentUser.username}).`
                : "";
            const restartHint = profile.requiresMainWebForIcon
                ? " Restart Discord once so the main client switches to Web (Chrome) and shows the green mobile icon."
                : " Sidecar Gateway is connecting now!";
            setFeedback({
                kind: "ok",
                text: `Validated ${res.tokenType === "bearer" ? "OAuth2 Bearer" : "User"} token for ${res.username ?? res.userId ?? "account"} as ${profile.label}.${restartHint}${mismatchWarn}`,
            });
        } catch (err: any) {
            setFeedback({ kind: "err", text: err?.message ?? "Validation request failed." });
        } finally {
            setBusy(false);
        }
    };

    const handleConnect = async () => {
        setBusy(true);
        try {
            const next = await Native.connectSidecar(sidecarTarget, readCurrentPresence());
            setStatus(next);
            setFeedback({
                kind: next.lastError ? "err" : "info",
                text: next.lastError ?? `Connecting ${profile.label} sidecar Gateway...`,
            });
        } finally {
            setBusy(false);
        }
    };

    const handleDisconnect = async () => {
        setBusy(true);
        try {
            const next = await Native.disconnectSidecar();
            setStatus(next);
            setFeedback({ kind: "info", text: "Sidecar Gateway disconnected." });
        } finally {
            setBusy(false);
        }
    };

    const handleClearToken = async () => {
        setBusy(true);
        try {
            await Native.clearPlatformToken(sidecarTarget);
            await refreshNativeState();
            setFeedback({ kind: "info", text: `Cleared saved ${profile.label} token from encrypted vault.` });
        } finally {
            setBusy(false);
        }
    };

    const isActiveHere = status?.platform === sidecarTarget;
    const statusLabel = isActiveHere
        ? `${status.state.toUpperCase()}${status.username ? ` (${status.username})` : ""}${status.sessionIdPrefix ? ` [session ${status.sessionIdPrefix}...]` : ""}`
        : "DISCONNECTED";

    return (
        <Card style={{ padding: "14px", display: "flex", flexDirection: "column", gap: "12px" }}>
            <Heading tag="h5">
                {profile.label} — Isolated Sidecar Session &amp; Token Validator
            </Heading>

            <Paragraph>
                Your main Desktop login stays completely isolated ({profile.requiresMainWebForIcon ? "switches to Web (Chrome) once a token is saved so Desktop never hides the mobile phone icon" : "stays 100% Native Desktop"}). The Node sidecar opens a clean Gateway-only socket with authentic {profile.label} headers and zero browser/Electron headers.
            </Paragraph>

            <Paragraph>
                <strong>Sidecar status:</strong> {statusLabel}
                {" | "}
                <strong>Saved token:</strong>{" "}
                {savedEntry
                    ? `${savedEntry.tokenType === "bearer" ? "OAuth2 Bearer" : "User"} (${savedEntry.username ?? savedEntry.userId ?? "validated"})`
                    : "None"}
            </Paragraph>

            {isActiveHere && status?.lastError && (
                <Notice.Warning>{status.lastError}</Notice.Warning>
            )}

            {profile.isConsole && (
                <Notice.Warning>
                    Linked accounts on this Discord profile — PlayStation Network: <strong>{linkedConsoles.playstation ?? "Not linked"}</strong> | Xbox: <strong>{linkedConsoles.xbox ?? "Not linked"}</strong>.
                    {" "}Linking PSN/Xbox in Discord happens server-to-server using Sony/Microsoft&apos;s private OAuth2 <code>client_secret</code> (Discord&apos;s <code>/oauth2/device/authorize</code> rejects public requests for Xbox <code>622174530214821906</code> and PlayStation <code>1008890872156405890</code>). If you have a console OAuth2 <code>Bearer</code> token (<code>identify</code> + <code>gateway.connect</code>/<code>voice</code>) or want to test a separate disposable user token on the isolated sidecar without risking your main Desktop login, validate it below.
                </Notice.Warning>
            )}

            <Flex style={{ gap: "8px", flexWrap: "wrap" }}>
                {profile.supportsPasswordLogin && (
                    <Button
                        size="small"
                        variant={activeTab === "login" ? "primary" : "secondary"}
                        onClick={() => setActiveTab("login")}
                    >
                        Mint via Spoofed {profile.label} Login
                    </Button>
                )}
                <Button
                    size="small"
                    variant={activeTab === "token" ? "primary" : "secondary"}
                    onClick={() => setActiveTab("token")}
                >
                    Validate &amp; Save Token
                </Button>
            </Flex>

            {activeTab === "login" && profile.supportsPasswordLogin ? (
                <Flex style={{ flexDirection: "column", gap: "8px" }}>
                    <TextInput
                        value={loginInput}
                        onChange={setLoginInput}
                        placeholder="Discord email or phone number"
                        disabled={busy || Boolean(mfaTicket)}
                    />
                    <TextInput
                        type="password"
                        value={passwordInput}
                        onChange={setPasswordInput}
                        placeholder="Discord password (sent directly to discord.com/api/v9/auth/login with clean mobile/VR headers)"
                        disabled={busy || Boolean(mfaTicket)}
                    />
                    {mfaTicket && (
                        <TextInput
                            value={mfaCode}
                            onChange={setMfaCode}
                            placeholder="6-digit 2FA / Authenticator code"
                            disabled={busy}
                        />
                    )}
                    <Flex style={{ gap: "8px", flexWrap: "wrap" }}>
                        {!mfaTicket ? (
                            <Button
                                size="small"
                                variant="positive"
                                disabled={busy || !loginInput.trim() || !passwordInput}
                                onClick={handleMintLogin}
                            >
                                {busy ? "Authenticating..." : `Mint & Validate ${profile.label} Token`}
                            </Button>
                        ) : (
                            <>
                                <Button
                                    size="small"
                                    variant="positive"
                                    disabled={busy || !mfaCode.trim()}
                                    onClick={handleSubmitMfa}
                                >
                                    {busy ? "Verifying 2FA..." : "Verify 2FA & Save Token"}
                                </Button>
                                <Button
                                    size="small"
                                    variant="secondary"
                                    disabled={busy}
                                    onClick={() => { setMfaTicket(null); setMfaCode(""); }}
                                >
                                    Cancel 2FA
                                </Button>
                            </>
                        )}
                    </Flex>
                </Flex>
            ) : (
                <Flex style={{ flexDirection: "column", gap: "8px" }}>
                    <TextInput
                        type="password"
                        value={tokenInput}
                        onChange={setTokenInput}
                        placeholder={profile.isConsole
                            ? "Paste \"Bearer <oauth2_token>\" or a separate sidecar user token"
                            : `Paste a ${profile.label} user token (stored encrypted in main process)`}
                        disabled={busy}
                    />
                    <Flex style={{ gap: "8px", flexWrap: "wrap" }}>
                        <Button
                            size="small"
                            variant="positive"
                            disabled={busy || !tokenInput.trim()}
                            onClick={handleValidateToken}
                        >
                            {busy ? "Validating..." : `Validate & Save ${profile.label} Token`}
                        </Button>
                    </Flex>
                </Flex>
            )}

            <Flex style={{ gap: "8px", flexWrap: "wrap" }}>
                <Button
                    size="small"
                    variant="secondary"
                    disabled={busy || !savedEntry}
                    onClick={handleConnect}
                >
                    Connect / Reconnect Sidecar
                </Button>
                <Button
                    size="small"
                    variant="secondary"
                    disabled={busy || !isActiveHere || status?.state === "disconnected"}
                    onClick={handleDisconnect}
                >
                    Disconnect Sidecar
                </Button>
                <Button
                    size="small"
                    variant="dangerSecondary"
                    disabled={busy || !savedEntry}
                    onClick={handleClearToken}
                >
                    Clear Saved Token
                </Button>
            </Flex>

            {feedback && (
                feedback.kind === "err"
                    ? <Notice.Warning>{feedback.text}</Notice.Warning>
                    : feedback.kind === "ok"
                        ? <Notice.Positive>{feedback.text}</Notice.Positive>
                        : <Notice.Info>{feedback.text}</Notice.Info>
            )}
        </Card>
    );
}

const settings = definePluginSettings({
    plateforme: {
        type: OptionType.SELECT,
        description: "The platform to emulate. Desktop/Web spoof the main client; Mobile/VR/Console use the isolated sidecar Gateway so your main Desktop login is never revoked.",
        restartNeeded: true,
        options: [
            { label: "Native (Host Default — No Spoof)", value: "native", default: true },
            { label: "Windows (Desktop)", value: "windows" },
            { label: "Linux (Desktop)", value: "linux" },
            { label: "macOS (Desktop)", value: "macos" },
            { label: "Web (Chrome)", value: "web" },
            { label: "Android (Mobile — Validated Sidecar + Main Web)", value: "android" },
            { label: "iOS / iPhone (Mobile — Validated Sidecar + Main Web)", value: "mobile" },
            { label: "VR Headset (Meta Quest — Validated Sidecar)", value: "vr" },
            { label: "Xbox (Console — OAuth2 Bearer / Experimental Sidecar)", value: "xbox" },
            { label: "PlayStation (Console — OAuth2 Bearer / Experimental Sidecar)", value: "playstation" }
        ],
    },
    sidecarPanel: {
        type: OptionType.COMPONENT,
        component: SidecarTokenManager,
    },
    aggressiveSpoofing: {
        type: OptionType.BOOLEAN,
        description: "Also normalize extra desktop metadata (device, locale, referrer) on Windows/Linux/macOS picks. Off by default.",
        restartNeeded: true,
        default: false
    },
    aggressiveLevel: {
        type: OptionType.SELECT,
        description: "How much extra desktop metadata to normalize when aggressive spoofing is enabled",
        restartNeeded: true,
        options: [
            { label: "Low (device + locale)", value: "low" },
            { label: "Medium (+ referrer cleanup)", value: "medium", default: true },
            { label: "High (+ referrer + full normalization)", value: "high" }
        ]
    },
    // Internal non-secret CSV of sidecar platforms that currently have a validated
    // token in the encrypted native vault (e.g. "android,vr"). Used synchronously
    // at StartAt.Init so Mobile picks switch the main client to Web without async races.
    sidecarConfiguredPlatforms: {
        type: OptionType.STRING,
        description: "Internal non-secret list of sidecar platforms configured in the encrypted vault.",
        default: "",
        hidden: true,
    },
});

function syncConfiguredFlagFromVault(summary: VaultPlatformSummary[]): void {
    try {
        const nextCsv = serializeConfiguredSidecarSet(summary.map(v => v.platform));
        if (settings.store.sidecarConfiguredPlatforms !== nextCsv) {
            settings.store.sidecarConfiguredPlatforms = nextCsv;
        }
    } catch { /* ignore */ }
}

function getSelectedPlatform(): PlatformKey {
    return normalizePlatformKey(settings.store.plateforme);
}

function hasConfiguredSidecarFlag(platform: PlatformKey): boolean {
    if (!isSidecarPlatform(platform)) return false;
    return parseConfiguredSidecarSet(settings.store.sidecarConfiguredPlatforms).has(platform);
}

function captureBootSnapshot(): BootSnapshot {
    const platform = getSelectedPlatform();
    const mainPlatform = resolveMainClientPlatform(platform, hasConfiguredSidecarFlag(platform));
    bootSnapshot = {
        platform,
        mainPlatform,
        aggressiveSpoofing: Boolean(settings.store.aggressiveSpoofing),
        aggressiveLevel: String(settings.store.aggressiveLevel ?? "medium"),
    };
    return bootSnapshot;
}

function getBootSnapshot(): BootSnapshot {
    return bootSnapshot ?? captureBootSnapshot();
}

function getEffectiveMainPlatform(): MainClientPlatform {
    return getBootSnapshot().mainPlatform;
}

function isMainPlatformActiveForState(mainPlatform: MainClientPlatform, aggressiveSpoofing: boolean): boolean {
    if (mainPlatform === "native") return false;
    const host = detectHostPlatform();
    if (mainPlatform === host && !(aggressiveSpoofing && DESKTOP_PLATFORMS.has(mainPlatform))) {
        return false;
    }
    return true;
}

function isSpoofingActive(): boolean {
    const snap = getBootSnapshot();
    return isMainPlatformActiveForState(snap.mainPlatform, snap.aggressiveSpoofing);
}

function shouldPatchSuperProperties(): boolean {
    if (!isSpoofingActive()) return false;
    return usesSuperPropertiesSync(getEffectiveMainPlatform());
}

function syncNativeHeaderProfile(platform: PlatformKey): void {
    try {
        void Native?.syncActivePlatform?.(platform);
    } catch { /* ignore */ }
}

async function syncVaultAndStartSidecar(): Promise<void> {
    if (!Native) return;
    try {
        const summary = await Native.getVaultSummary();
        syncConfiguredFlagFromVault(summary);

        const snap = getBootSnapshot();
        if (!isSidecarPlatform(snap.platform)) {
            await Native.disconnectSidecar();
            return;
        }

        const hasToken = summary.some(entry => entry.platform === snap.platform);
        if (!hasToken) {
            await Native.disconnectSidecar();
            return;
        }

        const presence = readCurrentPresence();
        lastPresenceSignature = JSON.stringify(presence);
        await Native.connectSidecar(snap.platform, presence);
    } catch { /* ignore */ }
}

function pushPresenceToSidecar(): void {
    if (!Native) return;
    const snap = getBootSnapshot();
    if (!isSidecarPlatform(snap.platform)) return;
    const presence = readCurrentPresence();
    const sig = JSON.stringify(presence);
    if (sig === lastPresenceSignature) return;
    lastPresenceSignature = sig;
    try {
        void Native.updateSidecarPresence(presence);
    } catch { /* ignore */ }
}

function neutralizeFastConnectSocket(fastConnect: { ws?: Record<string, any>; } | null | undefined): void {
    const ws = fastConnect?.ws;
    if (!ws) return;
    try { ws.onopen = null; } catch { /* ignore */ }
    try { ws.onmessage = null; } catch { /* ignore */ }
    try { ws.onerror = null; } catch { /* ignore */ }
    try { ws.onclose = null; } catch { /* ignore */ }
    try { ws.send = () => {}; } catch { /* ignore */ }
    try { ws.close?.(1000); } catch { /* ignore */ }
}

function restoreWindowWsProperty(target: Record<string, any>): void {
    try {
        Object.defineProperty(target, "_ws", {
            value: null,
            writable: true,
            configurable: true,
            enumerable: true
        });
    } catch {
        try { target._ws = null; } catch { /* ignore */ }
    }
    fastConnectTrapInstalled = false;
}

function installFastConnectGuard(target: Record<string, any> | undefined = typeof window !== "undefined" ? (window as any) : undefined): void {
    if (!target) return;

    if (target._ws != null) {
        neutralizeFastConnectSocket(target._ws);
        restoreWindowWsProperty(target);
        return;
    }

    if (fastConnectTrapInstalled) return;

    try {
        Object.defineProperty(target, "_ws", {
            configurable: true,
            enumerable: true,
            get() {
                return null;
            },
            set(value: any) {
                restoreWindowWsProperty(target);
                if (value != null) {
                    neutralizeFastConnectSocket(value);
                }
            }
        });
        fastConnectTrapInstalled = true;
    } catch {
        // Fallback: GatewaySocket patch still neutralizes window._ws if defineProperty is disallowed.
    }
}

function uninstallFastConnectGuard(target: Record<string, any> | undefined = typeof window !== "undefined" ? (window as any) : undefined): void {
    if (!target || !fastConnectTrapInstalled) return;
    restoreWindowWsProperty(target);
}

function buildCoherentProperties(baseProperties: Record<string, any> = {}): Record<string, any> {
    if (!isSpoofingActive()) return baseProperties;
    const snap = getBootSnapshot();
    const { mainPlatform } = snap;
    if (mainPlatform === "native") return baseProperties;

    const hostPlatform = detectHostPlatform();

    return applyPlatformProperties(baseProperties, {
        platform: mainPlatform,
        hostPlatform,
        aggressiveSpoofing: snap.aggressiveSpoofing,
        aggressiveLevel: snap.aggressiveLevel,
        currentUa: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
    });
}

function formatPlatformSummary(platform: PlatformKey, aggressiveSpoofing: boolean, aggressiveLevel: string): string {
    if (platform === "native") return "Native";
    const info = PLATFORM_INFOS[platform];
    const base = info.os ? `${info.os} (${info.browser})` : `${info.label} (${info.browser})`;
    const aggressive = aggressiveSpoofing && DESKTOP_PLATFORMS.has(platform)
        ? ` | Aggressive: ${aggressiveLevel}`
        : "";
    return `${base}${aggressive}`;
}

export default definePlugin({
    id: "PlatformEmulator",
    name: "PlatformEmulator",
    description: "PlatformEmulator lets you emulate Desktop/Web directly or run an isolated validated sidecar Gateway for Android, iOS, VR, Xbox, and PlayStation without revoking your main Desktop session. (dx maintains it, dont ask x2b for support with this)",
    tags: ["Privacy", "Utility"],
    authors: [TestcordDevs.sirphantom89, TestcordDevs.x2b],
    startAt: StartAt.Init,
    settings,
    settingsAboutComponent: () => (
        <Notice.Info>
            Desktop &amp; Web profiles align the main Chromium client directly. Android, iOS, VR, Xbox, and PlayStation use an isolated Node sidecar Gateway with their own validated platform token so your main Desktop login is never sent mismatched headers or revoked.
        </Notice.Info>
    ),
    patches: [
        {
            find: "getSuperPropertiesBase64:",
            predicate: () => shouldPatchSuperProperties(),
            replacement: {
                match: /function (\i)\((\i)\)\{(\i)=(\i)\((\i)=\{\.\.\.\5,\.\.\.\2\}\)\}/,
                replace: "function $1($2){$3=$4($5=$self.applySuperProperties({...$5,...$2}))}"
            }
        },
        {
            find: "_doIdentify(){",
            predicate: () => isSpoofingActive(),
            replacement: [
                {
                    match: /window\._ws=null,null!=(\i)/,
                    replace: "window._ws=null,$self.closeFastConnect($1),false"
                },
                {
                    match: /(?<="\[IDENTIFY\]"\);let \i=\{.{0,100}?\bproperties:)\i(?=[,}])/,
                    replace: "$self.buildIdentifyProperties($&)"
                },
                {
                    match: /let (\i)=void 0!==(\i)\?\2:(\i);(\i\.\i\.isDiscordGatewayPlaintextSet\(\))&&\(\1=\3\)/,
                    replace: "let $1=void 0!==$2?$2:$3;($4||$self.shouldUseJsonGatewayEncoding())&&($1=$3)"
                },
                {
                    match: /static canUse\(\)\{return ([^}]+)\}getAlgorithm\(\)\{return"zstd-stream"\}/,
                    replace: "static canUse(){return !$self.shouldAvoidNativeZstd()&&($1)}getAlgorithm(){return\"zstd-stream\"}"
                },
            ]
        }
    ],
    flux: {
        CONNECTION_OPEN() {
            void syncVaultAndStartSidecar();
        },
        SELF_PRESENCE_STORE_UPDATE() {
            pushPresenceToSidecar();
        },
        LOCAL_ACTIVITY_UPDATE() {
            pushPresenceToSidecar();
        },
        CONNECTION_CLOSED(event: { code?: number; reason?: string; }) {
            if (event?.code !== 4004 || !isSpoofingActive()) return;
            const mainPlatform = getEffectiveMainPlatform();
            const label = mainPlatform === "native" ? "Native" : PLATFORM_INFOS[mainPlatform].label;

            try {
                settings.store.plateforme = "native";
            } catch { /* ignore */ }
            syncNativeHeaderProfile("native");

            logger.warn(
                `Main Gateway closed with 4004 (${event.reason ?? "Authentication failed"}) while spoofing "${label}". Automatically reset PlatformEmulator to Native to protect the session.`
            );
            try {
                showToast(
                    `PlatformEmulator (${label}): Discord rejected the main session (4004). Auto-reset to Native — restart Discord before signing back in.`,
                    Toasts.Type.FAILURE
                );
            } catch { /* ignore */ }
        }
    },
    start() {
        const snap = captureBootSnapshot();
        syncNativeHeaderProfile(snap.platform);
        if (isSpoofingActive()) {
            installFastConnectGuard();
        }
        // If Discord is already connected (e.g. plugin toggled on after boot), start sidecar now.
        if (isSidecarPlatform(snap.platform)) {
            void syncVaultAndStartSidecar();
        }
    },
    stop() {
        uninstallFastConnectGuard();
        syncNativeHeaderProfile("native");
        try {
            void Native?.disconnectSidecar?.();
        } catch { /* ignore */ }
    },
    applySuperProperties(properties: Record<string, any>): Record<string, any> {
        if (!shouldPatchSuperProperties()) return properties;
        return buildCoherentProperties(properties);
    },
    buildIdentifyProperties(baseProperties: Record<string, any> = {}): Record<string, any> {
        return buildCoherentProperties(baseProperties);
    },
    shouldUseJsonGatewayEncoding(): boolean {
        return isSpoofingActive() && shouldUseJsonGatewayEncoding(getEffectiveMainPlatform());
    },
    shouldAvoidNativeZstd(): boolean {
        return isSpoofingActive() && shouldAvoidNativeZstd(getEffectiveMainPlatform());
    },
    closeFastConnect(fastConnect: { ws?: Record<string, any>; } | null | undefined) {
        neutralizeFastConnectSocket(fastConnect);
    },
    commands: [
        {
            name: "verify-platform",
            description: "Display the active main-client spoof profile, sidecar Gateway status, and linked console accounts.",
            execute: async (_args, ctx) => {
                const snap = getBootSnapshot();
                const pendingPlatform = getSelectedPlatform();
                const pendingAggressive = Boolean(settings.store.aggressiveSpoofing);
                const pendingLevel = String(settings.store.aggressiveLevel ?? "medium");
                const host = detectHostPlatform();
                const lines: string[] = [];

                const mainLabel = snap.mainPlatform === "native"
                    ? `Native (${host})`
                    : formatPlatformSummary(snap.mainPlatform, snap.aggressiveSpoofing, snap.aggressiveLevel);

                lines.push(`**Selected profile:** ${formatPlatformSummary(snap.platform, snap.aggressiveSpoofing, snap.aggressiveLevel)}`);
                lines.push(`**Main client identity:** ${mainLabel}${MOBILE_SIDECAR_PLATFORMS.has(snap.platform) && snap.mainPlatform === "web" ? " (Web mode so Desktop does not hide the mobile icon)" : ""}`);

                if (Native) {
                    try {
                        const [sidecarStatus, vault] = await Promise.all([
                            Native.getSidecarStatus(),
                            Native.getVaultSummary(),
                        ]);
                        if (isSidecarPlatform(snap.platform) || sidecarStatus.platform) {
                            const errSuffix = sidecarStatus.lastError ? ` — ${sidecarStatus.lastError}` : "";
                            lines.push(
                                `**Sidecar Gateway:** ${sidecarStatus.state}`
                                + `${sidecarStatus.platform ? ` (${PLATFORM_INFOS[sidecarStatus.platform].label})` : ""}`
                                + `${sidecarStatus.username ? ` as ${sidecarStatus.username}` : ""}`
                                + `${sidecarStatus.sessionIdPrefix ? ` [session ${sidecarStatus.sessionIdPrefix}...]` : ""}`
                                + errSuffix
                            );
                        }
                        if (vault.length > 0) {
                            lines.push(`**Validated vaulted tokens:** ${vault.map(v => `${PLATFORM_INFOS[v.platform].label} (${v.tokenType})`).join(", ")}`);
                        }
                    } catch { /* ignore */ }
                }

                if (CONSOLE_SIDECAR_PLATFORMS.has(snap.platform) || CONSOLE_SIDECAR_PLATFORMS.has(pendingPlatform)) {
                    const linked = getLinkedConsoleConnections();
                    lines.push(`**Linked consoles:** PlayStation (${linked.playstation ?? "not linked"}), Xbox (${linked.xbox ?? "not linked"})`);
                }

                const hasPendingChange = pendingPlatform !== snap.platform
                    || pendingAggressive !== snap.aggressiveSpoofing
                    || pendingLevel !== snap.aggressiveLevel;
                if (hasPendingChange) {
                    lines.push(`**Pending after restart:** ${formatPlatformSummary(pendingPlatform, pendingAggressive, pendingLevel)}`);
                }

                sendBotMessage(ctx.channel.id, {
                    content: lines.join("\n"),
                    author: {
                        username: "PlatformEmulator"
                    }
                });
            }
        }
    ]
});
