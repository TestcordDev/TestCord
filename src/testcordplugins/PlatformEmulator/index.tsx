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
import { findStoreLazy } from "@webpack";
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
    PLATFORM_INFOS,
    type PlatformKey,
    resolveMainClientPlatform,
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

const GatewayConnectionStore = findStoreLazy("GatewayConnectionStore");

interface GatewaySocketLike {
    presenceUpdate?: (status: string, since: number | null, activities: any[], afk: boolean) => void;
    isConnected?: () => boolean;
}

let fastConnectTrapInstalled = false;
let lastPresenceSignature = "";
let capturedGatewaySocket: GatewaySocketLike | null = null;
let lastRealMainPresence: SidecarPresence | null = null;
let mobileSidecarLive = false;
let suppressSidecarForward = false;
let sidecarWatchTimer: ReturnType<typeof setInterval> | null = null;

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

function sanitizeActivities(rawActivities: unknown): SidecarPresenceActivity[] {
    if (!Array.isArray(rawActivities)) return [];
    return rawActivities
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
}

function readCurrentPresence(): SidecarPresence {
    try {
        const local = SelfPresenceStore?.getLocalPresence?.();
        const rawStatus = local?.status ?? SelfPresenceStore?.getStatus?.() ?? "online";
        const status: SidecarPresence["status"] =
            rawStatus === "idle" || rawStatus === "dnd" || rawStatus === "invisible"
                ? rawStatus
                : "online";

        return {
            status,
            since: typeof local?.since === "number" ? local.since : 0,
            activities: sanitizeActivities(local?.activities),
            afk: Boolean(local?.afk),
        };
    } catch {
        return { status: "online", since: 0, activities: [], afk: false };
    }
}

function resolveGatewaySocket(): GatewaySocketLike | null {
    if (capturedGatewaySocket && typeof capturedGatewaySocket.presenceUpdate === "function") {
        return capturedGatewaySocket;
    }
    try {
        const sock = GatewayConnectionStore?.getSocket?.();
        if (sock && typeof sock.presenceUpdate === "function") {
            capturedGatewaySocket = sock;
            return sock;
        }
    } catch { /* ignore */ }
    return null;
}

function refreshMainDesktopPresence(): void {
    const sock = resolveGatewaySocket();
    if (!sock || typeof sock.presenceUpdate !== "function") return;
    try {
        if (typeof sock.isConnected === "function" && !sock.isConnected()) return;
    } catch { /* ignore */ }

    const real = lastRealMainPresence ?? readCurrentPresence();
    suppressSidecarForward = true;
    try {
        sock.presenceUpdate(real.status, real.since, real.activities, real.afk);
    } catch { /* ignore */ } finally {
        suppressSidecarForward = false;
    }
}

function applySidecarStatusToMobileIdle(status: SidecarStatusSnapshot | null | undefined, forceRefresh = false): void {
    const nextLive = Boolean(
        status
        && status.state === "connected"
        && status.platform
        && MOBILE_SIDECAR_PLATFORMS.has(status.platform)
    );
    if (nextLive !== mobileSidecarLive || (forceRefresh && nextLive)) {
        mobileSidecarLive = nextLive;
        refreshMainDesktopPresence();
    }
}

function stopSidecarStatusWatcher(): void {
    if (sidecarWatchTimer !== null) {
        clearInterval(sidecarWatchTimer);
        sidecarWatchTimer = null;
    }
}

function startSidecarStatusWatcher(): void {
    if (!Native || sidecarWatchTimer !== null) return;
    sidecarWatchTimer = setInterval(async () => {
        if (!Native) {
            stopSidecarStatusWatcher();
            return;
        }
        try {
            const st = await Native.getSidecarStatus();
            applySidecarStatusToMobileIdle(st);
            if (!isSidecarPlatform(getSelectedPlatform()) && st.state === "disconnected") {
                stopSidecarStatusWatcher();
            }
        } catch { /* ignore */ }
    }, 1500);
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
    const desktopRestartPending = resolveMainClientPlatform(selectedPlatform) !== getBootSnapshot().mainPlatform;

    const refreshNativeState = async () => {
        if (!Native) return;
        try {
            const [nextStatus, nextVault] = await Promise.all([
                Native.getSidecarStatus(),
                Native.getVaultSummary(),
            ]);
            setStatus(nextStatus);
            setVaultList(nextVault);
            applySidecarStatusToMobileIdle(nextStatus);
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
        const timer = setInterval(() => { void refreshNativeState(); }, 2000);
        return () => clearInterval(timer);
    }, [sidecarTarget]);

    if (!Native) {
        return (
            <Notice.Info>
                The isolated sidecar Gateway and platform token validator require the Testcord Desktop app. On Web, Desktop OS profiles work directly.
            </Notice.Info>
        );
    }

    if (!sidecarTarget || !profile) {
        return (
            <Flex style={{ flexDirection: "column", gap: "8px" }}>
                <Notice.Info>
                    Selected platform ({selectedPlatform === "native" ? "Native" : PLATFORM_INFOS[selectedPlatform].label}) runs directly on the main Desktop client (<code>Discord Client</code>) — no separate platform token is needed. Select Web, Android, iOS, VR, Xbox, or PlayStation above to configure an isolated sidecar session.
                </Notice.Info>
                {desktopRestartPending && (
                    <Notice.Warning>
                        Desktop OS profile changed — restart Discord once so the main Desktop client applies {selectedPlatform === "native" ? "Native" : PLATFORM_INFOS[selectedPlatform].label}.
                    </Notice.Warning>
                )}
            </Flex>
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
                const nextStatus = await Native.connectSidecar(sidecarTarget, readCurrentPresence());
                applySidecarStatusToMobileIdle(nextStatus);
                startSidecarStatusWatcher();
                await refreshNativeState();
                const hint = profile.requiresDesktopIdleForIcon
                    ? " Sidecar Gateway is connecting now and will automatically keep Desktop idle on the wire so Discord shows the green mobile icon — no restart needed!"
                    : " Sidecar Gateway is connecting now — no restart needed!";
                setFeedback({
                    kind: "ok",
                    text: `Validated ${profile.label} session for ${res.username ?? res.userId ?? "your account"}.${hint}`,
                });
            } else if (res.status === "captcha_required") {
                setActiveTab("token");
                setFeedback({
                    kind: "err",
                    text: res.message ?? "Discord requested hCaptcha for password login. Switch to \"Validate & Save Token\" and paste a token from a matching session.",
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
                const nextStatus = await Native.connectSidecar(sidecarTarget, readCurrentPresence());
                applySidecarStatusToMobileIdle(nextStatus);
                startSidecarStatusWatcher();
                await refreshNativeState();
                const hint = profile.requiresDesktopIdleForIcon
                    ? " Sidecar Gateway is connecting now and Desktop will auto-idle on the wire for the green mobile icon — no restart needed!"
                    : " Sidecar Gateway is connecting now — no restart needed!";
                setFeedback({
                    kind: "ok",
                    text: `2FA verified & ${profile.label} session saved for ${res.username ?? res.userId ?? "your account"}.${hint}`,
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
            const nextStatus = await Native.connectSidecar(sidecarTarget, readCurrentPresence());
            applySidecarStatusToMobileIdle(nextStatus);
            startSidecarStatusWatcher();
            await refreshNativeState();

            const mismatchWarn = currentUser?.id && res.userId && res.userId !== currentUser.id
                ? ` Warning: this token belongs to ${res.username ?? res.userId}, not your currently signed-in account (${currentUser.username}).`
                : "";
            const hint = profile.requiresDesktopIdleForIcon
                ? " Sidecar Gateway is connecting now and Desktop will auto-idle on the wire for the green mobile icon — no restart needed!"
                : " Sidecar Gateway is connecting now — no restart needed!";
            setFeedback({
                kind: "ok",
                text: `Validated ${res.tokenType === "bearer" ? "OAuth2 Bearer" : "User"} token for ${res.username ?? res.userId ?? "account"} as ${profile.label}.${hint}${mismatchWarn}`,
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
            applySidecarStatusToMobileIdle(next);
            startSidecarStatusWatcher();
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
            applySidecarStatusToMobileIdle(next);
            setFeedback({ kind: "info", text: "Sidecar Gateway disconnected. Desktop presence restored." });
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
                Your main Desktop login stays 100% Native <code>Discord Client</code> (messages always load and your Desktop token is never revoked).{" "}
                {profile.requiresDesktopIdleForIcon
                    ? "While this mobile sidecar is connected, Desktop automatically reports idle on the wire so Discord shows the green mobile phone icon — no restart needed!"
                    : `The Node sidecar opens an isolated Gateway-only socket with authentic ${profile.label} headers — no restart needed!`}
            </Paragraph>

            {desktopRestartPending && (
                <Notice.Warning>
                    You previously booted with a spoofed Desktop OS profile. Restart Discord once to return the main client to Native Desktop.
                </Notice.Warning>
            )}

            <Paragraph>
                <strong>Sidecar status:</strong> {statusLabel}
                {" | "}
                <strong>Saved token:</strong>{" "}
                {savedEntry
                    ? `${savedEntry.tokenType === "bearer" ? "OAuth2 Bearer" : "User"} (${savedEntry.username ?? savedEntry.userId ?? "validated"})`
                    : "None"}
                {profile.requiresDesktopIdleForIcon && (
                    <>
                        {" | "}
                        <strong>Desktop auto-idle:</strong> {mobileSidecarLive ? "Active" : "Standby"}
                    </>
                )}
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
                        placeholder={`Discord password (sent directly to discord.com/api/v9/auth/login with ${profile.label} headers)`}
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
        description: "The platform to emulate. Windows/Linux/macOS spoof the main Desktop client; Web, Android, iOS, VR, Xbox, and PlayStation run on the isolated sidecar Gateway so your main Desktop login is never revoked.",
        options: [
            { label: "Native (Host Default — No Spoof)", value: "native", default: true },
            { label: "Windows (Desktop)", value: "windows" },
            { label: "Linux (Desktop)", value: "linux" },
            { label: "macOS (Desktop)", value: "macos" },
            { label: "Web (Chrome — Validated Sidecar)", value: "web" },
            { label: "Android (Mobile — Validated Sidecar + Desktop Auto-Idle)", value: "android" },
            { label: "iOS / iPhone (Mobile — Validated Sidecar + Desktop Auto-Idle)", value: "mobile" },
            { label: "VR Headset (Meta Quest — Validated Sidecar)", value: "vr" },
            { label: "Xbox (Console — OAuth2 Bearer / Experimental Sidecar)", value: "xbox" },
            { label: "PlayStation (Console — OAuth2 Bearer / Experimental Sidecar)", value: "playstation" }
        ],
        onChange(newValue: string) {
            const next = normalizePlatformKey(newValue);
            syncNativeHeaderProfile(next);
            if (isSidecarPlatform(next)) {
                void syncVaultAndStartSidecar(next);
            } else {
                stopSidecarStatusWatcher();
                void disconnectSidecarAndRestoreDesktop();
            }
        },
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
});

function getSelectedPlatform(): PlatformKey {
    return normalizePlatformKey(settings.store.plateforme);
}

function captureBootSnapshot(): BootSnapshot {
    const platform = getSelectedPlatform();
    const mainPlatform = resolveMainClientPlatform(platform);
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

async function disconnectSidecarAndRestoreDesktop(): Promise<void> {
    applySidecarStatusToMobileIdle(null);
    if (!Native) return;
    try {
        await Native.disconnectSidecar();
    } catch { /* ignore */ }
}

async function syncVaultAndStartSidecar(targetOverride?: PlatformKey): Promise<void> {
    if (!Native) return;
    try {
        const target = targetOverride ?? getSelectedPlatform();
        const summary = await Native.getVaultSummary();

        if (!isSidecarPlatform(target)) {
            stopSidecarStatusWatcher();
            await disconnectSidecarAndRestoreDesktop();
            return;
        }

        const hasToken = summary.some(entry => entry.platform === target);
        if (!hasToken) {
            stopSidecarStatusWatcher();
            await disconnectSidecarAndRestoreDesktop();
            return;
        }

        const existing = await Native.getSidecarStatus();
        if (existing.platform === target && (existing.state === "connected" || existing.state === "connecting")) {
            applySidecarStatusToMobileIdle(existing, true);
            startSidecarStatusWatcher();
            return;
        }

        const presence = lastRealMainPresence ?? readCurrentPresence();
        lastPresenceSignature = JSON.stringify(presence);
        const nextStatus = await Native.connectSidecar(target, presence);
        applySidecarStatusToMobileIdle(nextStatus, true);
        startSidecarStatusWatcher();
    } catch { /* ignore */ }
}

function pushPresenceObjectToSidecar(presence: SidecarPresence): void {
    if (!Native) return;
    const target = getSelectedPlatform();
    if (!isSidecarPlatform(target)) return;
    const sig = JSON.stringify(presence);
    if (sig === lastPresenceSignature) return;
    lastPresenceSignature = sig;
    try {
        void Native.updateSidecarPresence(presence);
    } catch { /* ignore */ }
}

function pushPresenceToSidecar(): void {
    pushPresenceObjectToSidecar(readCurrentPresence());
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
    description: "PlatformEmulator lets you emulate Desktop OS directly or run an isolated validated sidecar Gateway for Web, Android, iOS, VR, Xbox, and PlayStation without revoking your main Desktop session. (dx maintains it, dont ask x2b for support with this)",
    tags: ["Privacy", "Utility"],
    authors: [TestcordDevs.sirphantom89, TestcordDevs.x2b],
    startAt: StartAt.Init,
    settings,
    settingsAboutComponent: () => (
        <Notice.Info>
            Windows, Linux, and macOS spoof the main Desktop client directly (keeping <code>Discord Client</code>). Web, Android, iOS, VR, Xbox, and PlayStation keep your main Desktop client 100% Native and run on an isolated Node sidecar Gateway with their own validated token so messages always load and your Desktop login is never revoked.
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
            ]
        },
        {
            find: "_doIdentify(){",
            replacement: {
                match: /presenceUpdate\((\i),(\i),(\i),(\i)\)\{this\.send\((\i\.PRESENCE_UPDATE),\{status:\1,since:\2,activities:\3,afk:\4\}\)\}/,
                replace: "presenceUpdate($1,$2,$3,$4){this.send($5,$self.transformMainPresence(this,$1,$2,$3,$4))}"
            }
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
            void syncVaultAndStartSidecar(snap.platform);
        }
    },
    stop() {
        uninstallFastConnectGuard();
        stopSidecarStatusWatcher();
        syncNativeHeaderProfile("native");
        void disconnectSidecarAndRestoreDesktop();
    },
    applySuperProperties(properties: Record<string, any>): Record<string, any> {
        if (!shouldPatchSuperProperties()) return properties;
        return buildCoherentProperties(properties);
    },
    buildIdentifyProperties(baseProperties: Record<string, any> = {}): Record<string, any> {
        return buildCoherentProperties(baseProperties);
    },
    transformMainPresence(
        socket: GatewaySocketLike | null,
        status: string,
        since: number | null,
        activities: any[],
        afk: boolean
    ): { status: string; since: number | null; activities: any[]; afk: boolean; } {
        if (socket && typeof socket.presenceUpdate === "function") {
            capturedGatewaySocket = socket;
        }

        const normalizedStatus: SidecarPresence["status"] =
            status === "idle" || status === "dnd" || status === "invisible"
                ? status
                : "online";

        lastRealMainPresence = {
            status: normalizedStatus,
            since: typeof since === "number" ? since : 0,
            activities: sanitizeActivities(activities),
            afk: Boolean(afk),
        };

        if (!suppressSidecarForward) {
            pushPresenceObjectToSidecar(lastRealMainPresence);
        }

        // Only while a Mobile (Android/iOS) sidecar is actively connected AND Desktop is
        // "online", report Desktop as auto-idle on the wire so Discord aggregates
        // { desktop: "idle", mobile: "online" } into the green mobile phone icon.
        if (mobileSidecarLive && normalizedStatus === "online") {
            return {
                status: "idle",
                since: Date.now(),
                activities,
                afk: true,
            };
        }

        return { status, since, activities, afk };
    },
    applySidecarStatus(status: SidecarStatusSnapshot | null | undefined): void {
        applySidecarStatusToMobileIdle(status);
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
                const activeSelected = getSelectedPlatform();
                const pendingAggressive = Boolean(settings.store.aggressiveSpoofing);
                const pendingLevel = String(settings.store.aggressiveLevel ?? "medium");
                const host = detectHostPlatform();
                const lines: string[] = [];

                const mainLabel = snap.mainPlatform === "native"
                    ? `Native (${host})`
                    : formatPlatformSummary(snap.mainPlatform, snap.aggressiveSpoofing, snap.aggressiveLevel);

                lines.push(`**Selected profile:** ${formatPlatformSummary(activeSelected, snap.aggressiveSpoofing, snap.aggressiveLevel)}`);
                lines.push(`**Main client identity:** ${mainLabel}${mobileSidecarLive ? " (Desktop auto-idle active for mobile phone icon)" : ""}`);

                if (Native) {
                    try {
                        const [sidecarStatus, vault] = await Promise.all([
                            Native.getSidecarStatus(),
                            Native.getVaultSummary(),
                        ]);
                        applySidecarStatusToMobileIdle(sidecarStatus);
                        if (isSidecarPlatform(activeSelected) || sidecarStatus.platform) {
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

                if (CONSOLE_SIDECAR_PLATFORMS.has(activeSelected)) {
                    const linked = getLinkedConsoleConnections();
                    lines.push(`**Linked consoles:** PlayStation (${linked.playstation ?? "not linked"}), Xbox (${linked.xbox ?? "not linked"})`);
                }

                const pendingMain = resolveMainClientPlatform(activeSelected);
                const hasPendingMainChange = pendingMain !== snap.mainPlatform
                    || (DESKTOP_PLATFORMS.has(pendingMain) && (
                        pendingAggressive !== snap.aggressiveSpoofing
                        || pendingLevel !== snap.aggressiveLevel
                    ));
                if (hasPendingMainChange) {
                    lines.push(`**Pending main-client change after restart:** ${formatPlatformSummary(activeSelected, pendingAggressive, pendingLevel)}`);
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
