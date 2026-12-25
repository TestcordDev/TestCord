/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./PrivacySecurityPanel.css";

import { useSettings } from "@api/Settings";
import { Card } from "@components/Card";
import { SettingsTab } from "@components/settings/tabs/BaseTab";
import { Modal, openModal, React, showToast, Toasts, useEffect, useRef, useState } from "@webpack/common";

export interface CoveredSurfacesState {
    scienceAnalytics: boolean;
    metrics: boolean;
    sentry: boolean;
    experimentalTracing: boolean;
    experimentalRtcDiagnostics: boolean;
    experimentalRemoteLogging: boolean;
    tokenGuard: boolean;
    webhookGuard: boolean;
    remoteCodeGuard: boolean;
    fetchXhrBeacon: boolean;
    linkTrackerGuard: boolean;
}

export type BlockOutcome = "blocked" | "stripped" | "monitored" | "alert";
export type HostRule = "allow" | "block";

export interface BlockedLog {
    id: string;
    timestamp: number;
    url: string;
    action: string;
    category: string;
    domain: string;
    outcome?: BlockOutcome;
}

export interface AllowedEventLog {
    id: string;
    timestamp: number;
    url: string;
    domain: string;
    method: string;
    resourceType: string;
    routeGroup?: string;
}

export interface SecurityAlert {
    id: string;
    timestamp: number;
    url: string;
    domain: string;
    keyword: string;
    message: string;
    acknowledged: boolean;
}

const FIRST_PARTY_HOSTS = [
    "discord.com",
    "discordapp.com",
    "discordapp.net",
    "discord.gg",
    "discord.media",
    "discord.dev"
];

const UNTRUSTED_KNOWN_HOSTS: Record<string, string> = {
    "manti.vendicated.dev": "ReviewDB backend (receives your Discord token)"
};

const TRUSTED_KNOWN_HOSTS: Record<string, string> = {
    "testcord.dev": "Official Testcord servers (API, badges, themes, and assets).",
    "cdn.jsdelivr.net": "jsDelivr public CDN (serves open-source assets, e.g. Shiki syntax highlighting).",
    "unpkg.com": "unpkg public CDN (serves npm package assets).",
    "api.spicylyrics.org": "Spicy Lyrics API (lyrics provider for Spotify & music controls).",
    "lrclib.net": "LRCLIB API (open-source synced lyrics provider)."
};

export type HostReputation = "first-party" | "trusted-third-party" | "third-party";

function matchKnown(map: Record<string, string>, host: string): string | undefined {
    if (map[host]) return map[host];
    for (const [known, note] of Object.entries(map)) {
        if (host === known || host.endsWith("." + known)) return note;
    }
    return undefined;
}

export function classifyHost(host: string): HostReputation {
    const h = (host || "").toLowerCase();
    if (h === "renderer-patch" || h.startsWith("renderer-patch")) return "first-party";
    if (FIRST_PARTY_HOSTS.some(fp => h === fp || h.endsWith("." + fp))) return "first-party";
    if (matchKnown(UNTRUSTED_KNOWN_HOSTS, h)) return "third-party";
    if (matchKnown(TRUSTED_KNOWN_HOSTS, h)) return "trusted-third-party";
    return "third-party";
}

export function hostReputationLabel(host: string): string {
    const h = (host || "").toLowerCase();
    if (h === "renderer-patch" || h.startsWith("renderer-patch")) return "Discord (Internal)";
    if (h === "testcord.dev" || h.endsWith(".testcord.dev")) return "Testcord";
    const rep = classifyHost(h);
    if (rep === "first-party") return "Discord";
    if (matchKnown(UNTRUSTED_KNOWN_HOSTS, h)) return "Untrusted third party";
    if (rep === "trusted-third-party") return "Trusted CDN";
    return "Third party";
}

export function hostReputationNote(host: string): string {
    const h = (host || "").toLowerCase();
    if (h === "renderer-patch" || h.startsWith("renderer-patch")) {
        return "Discord telemetry blocked directly in the renderer before leaving the client.";
    }
    if (classifyHost(h) === "first-party") return "Discord's own servers.";
    const untrusted = matchKnown(UNTRUSTED_KNOWN_HOSTS, h);
    if (untrusted) return untrusted;
    const trusted = matchKnown(TRUSTED_KNOWN_HOSTS, h);
    if (trusted) return trusted;
    return "An external host that is not Discord.";
}

export function repTagClass(host: string): "first" | "trusted" | "third" {
    const rep = classifyHost(host);
    if (rep === "first-party") return "first";
    if (rep === "trusted-third-party") return "trusted";
    return "third";
}

export interface RouteGroup {
    id: string;
    title: string;
    status: string;
    statusType: "active" | "monitored" | "ready" | "demand" | "plugin";
    endpoints: string[];
    description: string;
    count: number;
    blockedCount: number;
}

function formatTimeAgo(ts: number): string {
    const diff = Math.floor((Date.now() - ts) / 1000);
    if (diff < 5) return "1s ago";
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    return `${Math.floor(diff / 3600)}h ago`;
}

function getEventTitle(log: BlockedLog): string {
    if (log.category === "tracking") return "Discord analytics event blocked";
    if (log.category === "sentry") return "Sentry telemetry drop intercepted";
    if (log.category === "metrics") return "Metrics reporting disabled";
    if (log.category === "tracing") return "Discord API tracing blocked";
    if (log.category === "rtcDiagnostics") return "RTC call diagnostics blocked";
    if (log.category === "remoteLogging") return "Remote debug log upload blocked";
    if (log.category === "tokens") return "Authorization header stripped";
    if (log.category === "linkTracker") return `Tracking params stripped from ${log.domain}`;
    return `${log.action} on ${log.domain}`;
}

function buildBlockReport(log: BlockedLog): string {
    const parts = parseUrlParts(log.url);
    const lines = [
        `Event: ${getEventTitle(log)}`,
        `Category: ${log.category} (${getCategoryLabel(log.category)})`,
        `Action: ${log.action}`,
        `Caught by: ${getShieldForCategory(log.category)}`,
        `Outcome: ${log.outcome || "blocked"}`,
        `Domain: ${log.domain}`,
        `Reputation: ${hostReputationLabel(log.domain)} — ${hostReputationNote(log.domain)}`,
        `When: ${formatAbsoluteTime(log.timestamp)} (${formatTimeAgo(log.timestamp)})`,
        `Timestamp: ${log.timestamp}`,
        `Event ID: ${log.id}`,
        "",
        `Request URL: ${log.url}`,
        `  Scheme: ${parts.scheme}`,
        `  Host: ${parts.host}`,
        `  Port: ${parts.port}`,
        `  Path: ${parts.path}`
    ];
    if (parts.query) lines.push(`  Query: ${parts.query}`);
    return lines.join("\n");
}

function getCategoryLabel(category: string): string {
    switch (category) {
        case "tokens": return "Token";
        case "tracking": return "Tracking";
        case "sentry": return "Sentry";
        case "metrics": return "Metrics";
        case "tracing": return "Tracing";
        case "rtcDiagnostics": return "RTC Diag";
        case "remoteLogging": return "Remote Logs";
        case "webhooks": return "Webhook";
        case "remoteCode": return "Remote Code";
        case "linkTracker": return "Link Tracker";
        default: return "Filtered";
    }
}

function getShieldForCategory(category: string): string {
    switch (category) {
        case "tokens": return "Token Guard";
        case "tracking": return "Science / Analytics";
        case "sentry": return "Sentry";
        case "metrics": return "Metrics";
        case "tracing": return "Tracing";
        case "rtcDiagnostics": return "RTC Diagnostics";
        case "remoteLogging": return "Remote Logs";
        case "webhooks": return "Webhook Guard";
        case "remoteCode": return "Remote Code Guard";
        case "linkTracker": return "Link Tracker Stripper";
        default: return "Custom Filtering";
    }
}

function getEventExplanation({ category, outcome }: BlockedLog): string {
    switch (category) {
        case "tokens": return "An Authorization header was about to be sent to a non-Discord host. The guard stripped the credential before the request left; the request itself still went out without it.";
        case "tracking": return "A Discord analytics/science telemetry request was matched and cancelled before it was sent.";
        case "sentry": return "An outbound Sentry error-reporting request was intercepted and dropped.";
        case "metrics": return "A metrics-reporting request was matched and cancelled.";
        case "tracing": return "A Discord first-party API tracing request (/tracing) was matched and cancelled before it was sent.";
        case "rtcDiagnostics": return "A Discord call-quality diagnostic report (/rtc/... or /voice/...) was matched and cancelled without affecting voice or video.";
        case "remoteLogging": return "A Discord remote debug-log collection upload was intercepted and blocked. Local logs remain unaffected.";
        case "webhooks": return "A Discord webhook request was observed and logged for monitoring.";
        case "remoteCode": return outcome === "monitored"
            ? "The Remote Code Guard logged this request without blocking it."
            : "The Remote Code Guard blocked a request that could load remote code.";
        case "linkTracker": return "An outbound request carried known tracking/attribution parameters (utm_*, fbclid, etc.). The guard removed them and redirected to the cleaned URL. Only allowlisted tracking params are stripped; load-bearing params are preserved. This reduces referral-chain leakage but does not stop tracking by the destination site itself.";
        default: return "This request matched a custom filtering rule and was acted on by the traffic guard.";
    }
}

interface ParsedUrlParts {
    scheme: string;
    host: string;
    port: string;
    path: string;
    query: string;
}

function parseUrlParts(rawUrl: string): ParsedUrlParts {
    try {
        const u = new URL(rawUrl);
        return {
            scheme: u.protocol.replace(/:$/, ""),
            host: u.hostname,
            port: u.port || (u.protocol === "https:" ? "443" : u.protocol === "http:" ? "80" : "—"),
            path: u.pathname || "/",
            query: u.search ? u.search.replace(/^\?/, "") : ""
        };
    } catch {
        return { scheme: "—", host: rawUrl, port: "—", path: "—", query: "" };
    }
}

function formatAbsoluteTime(ts: number): string {
    try {
        return new Date(ts).toLocaleString();
    } catch {
        return String(ts);
    }
}

function copyTextToClipboard(value: string) {
    try {
        navigator.clipboard.writeText(value);
    } catch {
        const ta = document.createElement("textarea");
        ta.value = value;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); } catch { }
        document.body.removeChild(ta);
    }
}

interface AllowedRequestsModalProps {
    modalProps: any;
    initialRoute: string;
    initialLogs: AllowedEventLog[];
    outboundRoutes: RouteGroup[];
    onClearLogs: () => Promise<void>;
}

function AllowedRequestsModal({
    modalProps,
    initialRoute,
    initialLogs,
    outboundRoutes,
    onClearLogs
}: AllowedRequestsModalProps) {
    const [logs, setLogs] = useState<AllowedEventLog[]>(initialLogs);
    const [searchQuery, setSearchQuery] = useState("");
    const [selectedRoute, setSelectedRoute] = useState(initialRoute);
    const [isRouteOpen, setIsRouteOpen] = useState(false);
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const routeSelectRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const handleKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setIsRouteOpen(false);
        };
        const handleOutside = (e: MouseEvent) => {
            if (routeSelectRef.current && !routeSelectRef.current.contains(e.target as Node)) {
                setIsRouteOpen(false);
            }
        };
        document.addEventListener("keydown", handleKey);
        document.addEventListener("mousedown", handleOutside);
        return () => {
            document.removeEventListener("keydown", handleKey);
            document.removeEventListener("mousedown", handleOutside);
        };
    }, []);

    const filteredLogs = logs.filter(log => {
        const matchesRoute = selectedRoute === "all" || log.routeGroup === selectedRoute;
        if (!matchesRoute) return false;
        if (!searchQuery) return true;
        const q = searchQuery.toLowerCase();
        return (
            log.domain.toLowerCase().includes(q) ||
            log.url.toLowerCase().includes(q) ||
            log.method.toLowerCase().includes(q) ||
            (log.routeGroup && log.routeGroup.toLowerCase().includes(q))
        );
    });

    const handleCopy = (url: string, id: string) => {
        copyTextToClipboard(url);
        setCopiedId(id);
        setTimeout(() => setCopiedId(prev => (prev === id ? null : prev)), 1500);
    };

    const handleClear = async () => {
        await onClearLogs();
        setLogs([]);
    };

    return (
        <Modal
            title={
                <div className="ps-block-modal-title-group">
                    <span className="ps-badge ps-badge-green">Allowed Outbound Traffic</span>
                    <h3 className="ps-block-modal-title">Allowed Outbound Requests Inspector</h3>
                </div>
            }
            role="dialog"
            size="xl"
            {...modalProps}
        >
            <div className="ps-block-modal-body ps-allowed-modal-body">
                <div className="ps-allowed-toolbar">
                    <div className="ps-allowed-search-box">
                        <input
                            type="text"
                            className="ps-search-input ps-allowed-search-input"
                            placeholder="Search allowed requests by URL, domain, or method..."
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                className="ps-search-clear"
                                onClick={() => setSearchQuery("")}
                                aria-label="Clear search"
                            >
                                ✕
                            </button>
                        )}
                    </div>
                    <div className="ps-allowed-toolbar-actions">
                        <div className="ps-custom-select-wrapper ps-allowed-route-select" ref={routeSelectRef}>
                            <button
                                type="button"
                                aria-haspopup="listbox"
                                aria-expanded={isRouteOpen}
                                className={`ps-custom-select-trigger ${isRouteOpen ? "ps-custom-select-open" : ""}`}
                                onClick={() => setIsRouteOpen(prev => !prev)}
                            >
                                <span className="ps-custom-select-value">
                                    {selectedRoute === "all" ? "All Outbound Routes" : selectedRoute}
                                </span>
                                <svg
                                    className={`ps-custom-select-chevron ${isRouteOpen ? "ps-chevron-rotated" : ""}`}
                                    width="16"
                                    height="16"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                >
                                    <polyline points="6 9 12 15 18 9" />
                                </svg>
                            </button>

                            {isRouteOpen && (
                                <div className="ps-custom-select-menu" role="listbox">
                                    <button
                                        type="button"
                                        role="option"
                                        aria-selected={selectedRoute === "all"}
                                        className={`ps-custom-select-item ${selectedRoute === "all" ? "ps-custom-select-item-selected" : ""}`}
                                        onClick={() => {
                                            setSelectedRoute("all");
                                            setIsRouteOpen(false);
                                        }}
                                    >
                                        <span>All Outbound Routes</span>
                                        {selectedRoute === "all" && (
                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                <polyline points="20 6 9 17 4 12" />
                                            </svg>
                                        )}
                                    </button>
                                    {outboundRoutes.map(r => {
                                        const isSelected = r.title === selectedRoute;
                                        return (
                                            <button
                                                type="button"
                                                role="option"
                                                aria-selected={isSelected}
                                                key={r.id}
                                                className={`ps-custom-select-item ${isSelected ? "ps-custom-select-item-selected" : ""}`}
                                                onClick={() => {
                                                    setSelectedRoute(r.title);
                                                    setIsRouteOpen(false);
                                                }}
                                            >
                                                <span>{r.title}</span>
                                                {isSelected && (
                                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                        <polyline points="20 6 9 17 4 12" />
                                                    </svg>
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                        <button
                            type="button"
                            className="ps-btn ps-btn-stop"
                            disabled={logs.length === 0}
                            onClick={handleClear}
                        >
                            Clear Logs
                        </button>
                    </div>
                </div>

                <div className="ps-allowed-list">
                    {filteredLogs.length > 0 ? (
                        filteredLogs.map(log => (
                            <div key={log.id} className="ps-allowed-item">
                                <div className="ps-allowed-item-head">
                                    <div className="ps-allowed-item-meta">
                                        <span className={`ps-method-tag ${log.method === "POST" ? "ps-method-post" : "ps-method-get"}`}>
                                            {log.method}
                                        </span>
                                        <span className="ps-allowed-domain">{log.domain}</span>
                                        <span className="ps-badge ps-badge-xs ps-badge-blue">
                                            {log.routeGroup || "Outbound"}
                                        </span>
                                    </div>
                                    <span className="ps-allowed-time">{formatTimeAgo(log.timestamp)}</span>
                                </div>
                                <button
                                    type="button"
                                    className="ps-mono ps-allowed-url"
                                    onClick={() => handleCopy(log.url, log.id)}
                                    title="Click to copy full request URL"
                                >
                                    {log.url}
                                    {copiedId === log.id && <span className="ps-copied-note">✓ Copied</span>}
                                </button>
                            </div>
                        ))
                    ) : (
                        <div className="ps-no-results ps-allowed-empty">
                            No allowed requests recorded matching criteria.
                        </div>
                    )}
                </div>
            </div>

            <div className="ps-block-modal-footer">
                <span className="ps-allowed-footer-count">
                    Showing {filteredLogs.length} of {logs.length} allowed requests
                </span>
            </div>
        </Modal>
    );
}

interface GuardEventDetailsModalProps {
    modalProps: any;
    selectedBlock: BlockedLog;
    initialHostRule?: HostRule;
    onSetHostRule: (host: string, rule: HostRule) => Promise<void>;
    onClearHostRule: (host: string) => Promise<void>;
}

function GuardEventDetailsModal({
    modalProps,
    selectedBlock,
    initialHostRule,
    onSetHostRule,
    onClearHostRule
}: GuardEventDetailsModalProps) {
    const [copied, setCopied] = useState(false);
    const [hostRule, setLocalHostRule] = useState<HostRule | undefined>(initialHostRule);
    const parts = parseUrlParts(selectedBlock.url);
    const outcome = selectedBlock.outcome || "blocked";

    const handleCopy = () => {
        copyTextToClipboard(buildBlockReport(selectedBlock));
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
    };

    const handleSetRule = async (rule: HostRule) => {
        setLocalHostRule(rule);
        await onSetHostRule(selectedBlock.domain, rule);
    };

    const handleClearRule = async () => {
        setLocalHostRule(undefined);
        await onClearHostRule(selectedBlock.domain);
    };

    return (
        <Modal
            role="dialog"
            aria-modal="true"
            title={
                <div className="ps-block-modal-header">
                    <div className="ps-block-modal-title-group">
                        <span className={`ps-block-category-tag ps-outcome-${outcome}`}>
                            {getCategoryLabel(selectedBlock.category)}
                        </span>
                        <h3 className="ps-block-modal-title">{getEventTitle(selectedBlock)}</h3>
                    </div>
                </div>
            }
            {...modalProps}
        >
            <div className="ps-block-modal-body">
                <p className="ps-block-modal-explain">{getEventExplanation(selectedBlock)}</p>

                <div className="ps-block-detail-grid">
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Action</span>
                        <span className="ps-block-detail-val">{selectedBlock.action}</span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Category</span>
                        <span className="ps-block-detail-val">{selectedBlock.category}</span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Caught by</span>
                        <span className="ps-block-detail-val">{getShieldForCategory(selectedBlock.category)}</span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Domain</span>
                        <span className="ps-block-detail-val ps-mono">{selectedBlock.domain}</span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Reputation</span>
                        <span className="ps-block-detail-val">
                            <span className={`ps-rep-tag ps-rep-${repTagClass(selectedBlock.domain)}`}>{hostReputationLabel(selectedBlock.domain)}</span>
                            <span className="ps-rep-note">{hostReputationNote(selectedBlock.domain)}</span>
                        </span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Host rule</span>
                        <span className="ps-block-detail-val">
                            {hostRule
                                ? (hostRule === "allow" ? "Token forwarding allowed" : "Always blocked")
                                : "None (default handling)"}
                        </span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Outcome</span>
                        <span className="ps-block-detail-val">{outcome}</span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">When</span>
                        <span className="ps-block-detail-val">{formatAbsoluteTime(selectedBlock.timestamp)} ({formatTimeAgo(selectedBlock.timestamp)})</span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Event ID</span>
                        <span className="ps-block-detail-val ps-mono">{selectedBlock.id}</span>
                    </div>
                </div>

                <h4 className="ps-block-detail-subhead">Request</h4>
                <div className="ps-block-url-full ps-mono" title={selectedBlock.url}>{selectedBlock.url}</div>
                <div className="ps-block-detail-grid">
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Scheme</span>
                        <span className="ps-block-detail-val ps-mono">{parts.scheme}</span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Host</span>
                        <span className="ps-block-detail-val ps-mono">{parts.host}</span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Port</span>
                        <span className="ps-block-detail-val ps-mono">{parts.port}</span>
                    </div>
                    <div className="ps-block-detail-row">
                        <span className="ps-block-detail-key">Path</span>
                        <span className="ps-block-detail-val ps-mono">{parts.path}</span>
                    </div>
                    {parts.query && (
                        <div className="ps-block-detail-row">
                            <span className="ps-block-detail-key">Query</span>
                            <span className="ps-block-detail-val ps-mono">{parts.query}</span>
                        </div>
                    )}
                </div>
            </div>

            <div className="ps-block-modal-footer">
                <div className="ps-block-modal-actions">
                    {classifyHost(selectedBlock.domain) !== "first-party" && (
                        hostRule
                            ? (
                                <button
                                    type="button"
                                    className="ps-host-action-btn ps-host-action-clear"
                                    onClick={handleClearRule}
                                >
                                    Clear host rule
                                </button>
                            )
                            : (
                                <>
                                    <button
                                        type="button"
                                        className="ps-host-action-btn ps-host-action-allow"
                                        onClick={() => handleSetRule("allow")}
                                    >
                                        Allow token forwarding
                                    </button>
                                    <button
                                        type="button"
                                        className="ps-host-action-btn ps-host-action-block"
                                        onClick={() => handleSetRule("block")}
                                    >
                                        Always block this host
                                    </button>
                                </>
                            )
                    )}
                </div>
                <button
                    type="button"
                    className="ps-block-copy-btn"
                    onClick={handleCopy}
                >
                    {copied ? "Copied" : "Copy details"}
                </button>
            </div>
        </Modal>
    );
}

export interface DnsProviderEntry {
    doh: string;
    fallback: string;
    dot?: string;
    custom?: boolean;
}

export interface DnsSettingsState {
    strictMode: boolean;
    secondaryProviderName: string | null;
    timeoutMs: number;
    ttlMinutes: number;
    showNotifications: boolean;
}

const DNS_TIMEOUT_OPTIONS = [1500, 3000, 5000, 10000] as const;
const DNS_TTL_OPTIONS = [1, 5, 15, 30, 60] as const;

function formatTimeoutLabel(ms: number): string {
    return `${ms / 1000}s`;
}

function getLatencyBadge(ms: number | undefined): { text: string; tone: "fast" | "medium" | "slow" | "error"; } | null {
    if (typeof ms !== "number") return null;
    if (ms < 0) return { text: "timeout", tone: "error" };
    if (ms <= 80) return { text: `${ms}ms`, tone: "fast" };
    if (ms <= 200) return { text: `${ms}ms`, tone: "medium" };
    return { text: `${ms}ms`, tone: "slow" };
}

export function PrivacySecurityPanel() {
    const [loading, setLoading] = useState(true);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [currentPage, setCurrentPage] = useState(1);
    const [searchQuery, setSearchQuery] = useState("");
    const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
    const [experimentsExpanded, setExperimentsExpanded] = useState(false);
    const [hostRulesExpanded, setHostRulesExpanded] = useState(false);
    const [customDnsExpanded, setCustomDnsExpanded] = useState(false);
    const [dnsSettingsExpanded, setDnsSettingsExpanded] = useState(false);
    const LOGS_PER_PAGE = 7;

    const settings = useSettings(["plugins.NoTrack.disableAnalytics"]);
    const noTrackOn = settings.plugins?.NoTrack?.disableAnalytics !== false;

    const eventsCardRef = useRef<HTMLDivElement>(null);

    const [isDnsOpen, setIsDnsOpen] = useState(false);
    const selectRef = useRef<HTMLDivElement>(null);

    const [isSecondaryDnsOpen, setIsSecondaryDnsOpen] = useState(false);
    const secondarySelectRef = useRef<HTMLDivElement>(null);

    const [isCategoryOpen, setIsCategoryOpen] = useState(false);
    const categorySelectRef = useRef<HTMLDivElement>(null);

    const [isLimitOpen, setIsLimitOpen] = useState(false);
    const limitSelectRef = useRef<HTMLDivElement>(null);

    const LIMIT_OPTIONS = [
        { label: "250 logs", value: 250 },
        { label: "500 logs", value: 500 },
        { label: "1,000 logs", value: 1000 },
        { label: "2,500 logs", value: 2500 },
        { label: "5,000 logs", value: 5000 },
        { label: "10,000 logs", value: 10000 }
    ];

    useEffect(() => {
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            setIsDnsOpen(false);
            setIsSecondaryDnsOpen(false);
            setIsCategoryOpen(false);
            setIsLimitOpen(false);
        };
        document.addEventListener("keydown", handleEscape);
        return () => document.removeEventListener("keydown", handleEscape);
    }, []);

    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (selectRef.current && !selectRef.current.contains(e.target as Node)) {
                setIsDnsOpen(false);
            }
            if (secondarySelectRef.current && !secondarySelectRef.current.contains(e.target as Node)) {
                setIsSecondaryDnsOpen(false);
            }
            if (categorySelectRef.current && !categorySelectRef.current.contains(e.target as Node)) {
                setIsCategoryOpen(false);
            }
            if (limitSelectRef.current && !limitSelectRef.current.contains(e.target as Node)) {
                setIsLimitOpen(false);
            }
        };
        document.addEventListener("mousedown", handleClickOutside);
        return () => document.removeEventListener("mousedown", handleClickOutside);
    }, []);

    const [counters, setCounters] = useState({
        totalBlocked: 0,
        totalStripped: 0,
        tracking: 0,
        network: 0,
        tokens: 0,
        webhooks: 0,
        remoteCode: 0,
        linkTracker: 0
    });

    const [hostRules, setHostRules] = useState<Record<string, HostRule>>({});
    const [alerts, setAlerts] = useState<SecurityAlert[]>([]);

    const [shields, setShields] = useState<CoveredSurfacesState>({
        scienceAnalytics: true,
        metrics: true,
        sentry: true,
        experimentalTracing: false,
        experimentalRtcDiagnostics: false,
        experimentalRemoteLogging: false,
        tokenGuard: true,
        webhookGuard: true,
        remoteCodeGuard: true,
        fetchXhrBeacon: true,
        linkTrackerGuard: true
    });

    const [dnsProviders, setDnsProviders] = useState<Record<string, DnsProviderEntry>>({
        "Cloudflare 1.1.1.1": { doh: "https://cloudflare-dns.com/dns-query", fallback: "1.1.1.1", dot: "cloudflare-dns.com" },
        "Cloudflare Security (Malware)": { doh: "https://security.cloudflare-dns.com/dns-query", fallback: "1.1.1.2", dot: "security.cloudflare-dns.com" },
        "Cloudflare Family": { doh: "https://family.cloudflare-dns.com/dns-query", fallback: "1.1.1.3", dot: "family.cloudflare-dns.com" },
        "Quad9": { doh: "https://dns.quad9.net/dns-query", fallback: "9.9.9.9", dot: "dns.quad9.net" },
        "Quad9 ECS": { doh: "https://dns11.quad9.net/dns-query", fallback: "9.9.9.11", dot: "dns11.quad9.net" },
        "DNS.SB": { doh: "https://doh.dns.sb/dns-query", fallback: "185.222.222.222", dot: "dot.sb" },
        "AdGuard Default": { doh: "https://dns.adguard-dns.com/dns-query", fallback: "94.140.14.14", dot: "dns.adguard-dns.com" },
        "AdGuard Family": { doh: "https://family.adguard-dns.com/dns-query", fallback: "94.140.14.15", dot: "family.adguard-dns.com" },
        "AdGuard Unfiltered": { doh: "https://unfiltered.adguard-dns.com/dns-query", fallback: "94.140.14.140", dot: "unfiltered.adguard-dns.com" },
        "Google Public DNS": { doh: "https://dns.google/dns-query", fallback: "8.8.8.8", dot: "dns.google" },
        "Control D Unfiltered": { doh: "https://freedns.controld.com/p0", fallback: "76.76.2.0", dot: "p0.freedns.controld.com" },
        "Control D Malware": { doh: "https://freedns.controld.com/malware", fallback: "76.76.2.1", dot: "p1.freedns.controld.com" },
        "OpenDNS Home": { doh: "https://doh.opendns.com/dns-query", fallback: "208.67.222.222", dot: "dns.opendns.com" },
        "OpenDNS FamilyShield": { doh: "https://doh.familyshield.opendns.com/dns-query", fallback: "208.67.222.123", dot: "familyshield.opendns.com" }
    });
    const [selectedDns, setSelectedDns] = useState("Cloudflare 1.1.1.1");
    const [activeTestBtn, setActiveTestBtn] = useState<"doh" | "dot" | "auto" | null>(null);
    const [dnsEngineEnabled, setDnsEngineEnabled] = useState(true);
    const [dnsApplied, setDnsApplied] = useState(false);
    const [dnsError, setDnsError] = useState<string | null>(null);
    const [dnsLatencies, setDnsLatencies] = useState<Record<string, number>>({});
    const [isPingingDns, setIsPingingDns] = useState(false);
    const [dnsSettings, setDnsSettings] = useState<DnsSettingsState>({
        strictMode: false,
        secondaryProviderName: null,
        timeoutMs: 3000,
        ttlMinutes: 15,
        showNotifications: true
    });
    const [customDnsName, setCustomDnsName] = useState("");
    const [customDnsDoh, setCustomDnsDoh] = useState("");
    const [customDnsDot, setCustomDnsDot] = useState("");
    const [customDnsError, setCustomDnsError] = useState<string | null>(null);
    const [isSavingCustomDns, setIsSavingCustomDns] = useState(false);
    const [dnsCacheStats, setDnsCacheStats] = useState({ size: 0, maxCapacity: 256, ttlMinutes: 15, hits: 0, misses: 0 });
    const [diagnosticLogs, setDiagnosticLogs] = useState<string[]>([
        "Secure Connect console ready."
    ]);
    const [ipcError, setIpcError] = useState(false);

    const [outboundRoutes, setOutboundRoutes] = useState<RouteGroup[]>([
        {
            id: "discord_api",
            title: "Discord API and gateway",
            status: "Monitored",
            statusType: "monitored",
            endpoints: ["discord.com", "gateway.discord.gg"],
            description: "Core account, message, guild, presence, voice, and call signaling traffic.",
            count: 0,
            blockedCount: 0
        },
        {
            id: "discord_media",
            title: "Discord media and assets",
            status: "Monitored",
            statusType: "monitored",
            endpoints: ["cdn.discordapp.com", "media.discordapp.net"],
            description: "Avatars, attachments, embeds, application assets, and other Discord media.",
            count: 0,
            blockedCount: 0
        },
        {
            id: "secure_connect_resolver",
            title: "Secure Connect resolver",
            status: "Active",
            statusType: "active",
            endpoints: ["Configured encrypted DNS endpoint"],
            description: "Uses the selected encrypted DNS endpoint while Secure Connect is active or a resolver test is requested.",
            count: 0,
            blockedCount: 0
        },
        {
            id: "ai_providers",
            title: "AI provider APIs",
            status: "On demand",
            statusType: "demand",
            endpoints: ["Groq", "OpenAI", "Anthropic", "Gemini", "selected provider"],
            description: "Used only by an enabled AI feature with a provider configured by the user.",
            count: 0,
            blockedCount: 0
        },
        {
            id: "optional_plugins",
            title: "Optional plugin services",
            status: "Plugin controlled",
            statusType: "plugin",
            endpoints: ["GitHub", "translation", "analysis", "user-selected services"],
            description: "Used only by the matching enabled plugin or a manual action. Destinations vary by plugin.",
            count: 0,
            blockedCount: 0
        },
        {
            id: "badge_spoofer",
            title: "Badge Spoofer (/api/v9/science)",
            status: "Permitted",
            statusType: "active",
            endpoints: ["discord.com/api/v9/science?source=badge_spoofer", "badge_spoofer"],
            description: "Permits spoofed playtime and game-launch telemetry for profile badge progression without being blocked by Science / Analytics shields.",
            count: 0,
            blockedCount: 0
        }
    ]);

    const [logs, setLogs] = useState<BlockedLog[]>([]);
    const [maxLogs, setMaxLogsState] = useState(500);
    const [allowedLogs, setAllowedLogs] = useState<AllowedEventLog[]>([]);

    const handleMaxLogsChange = async (newLimit: number) => {
        setMaxLogsState(newLimit);
        if (VencordNative?.privacy?.setMaxLogs) {
            const updated = await VencordNative.privacy.setMaxLogs(newLimit);
            if (updated) setMaxLogsState(updated);
        }
    };

    const fetchData = async () => {
        try {
            if (VencordNative?.privacy?.getData) {
                const data = await VencordNative.privacy.getData();
                if (data) {
                    if (data.counters) setCounters(data.counters);
                    if (data.shields) setShields(data.shields);
                    if (typeof data.maxLogs === "number") setMaxLogsState(data.maxLogs);
                    if (data.outboundRoutes) {
                        setOutboundRoutes(data.outboundRoutes.filter((r: any) => r.id !== "updates" && r.id !== "services" && r.id !== "client_updates" && r.id !== "client_services"));
                    }
                    if (data.dnsProviders) setDnsProviders(data.dnsProviders);
                    if (data.selectedDnsProvider) setSelectedDns(data.selectedDnsProvider);
                    if (typeof data.dnsEnabled === "boolean") setDnsEngineEnabled(data.dnsEnabled);
                    if (typeof data.dnsApplied === "boolean") setDnsApplied(data.dnsApplied);
                    if (data.dnsLastError === null || typeof data.dnsLastError === "string") setDnsError(data.dnsLastError);
                    if (data.dnsLatencies) setDnsLatencies(data.dnsLatencies);
                    if (data.dnsCacheStats) setDnsCacheStats(data.dnsCacheStats);
                    if (data.dnsSettings) setDnsSettings(prev => ({ ...prev, ...data.dnsSettings }));

                    const fetchedLogs: BlockedLog[] = data.logs || [];
                    setLogs(fetchedLogs);
                    if (Array.isArray(data.allowedLogs)) setAllowedLogs(data.allowedLogs);
                    if (data.hostRules) setHostRules(data.hostRules);
                    if (Array.isArray(data.alerts)) setAlerts(data.alerts);
                }
            }
            setIpcError(false);
        } catch {
            setIpcError(true);
        } finally {
            setLoading(false);
        }
    };

    const handleManualRefresh = async () => {
        if (isRefreshing) return;
        setIsRefreshing(true);
        try {
            await fetchData();
        } finally {
            setTimeout(() => setIsRefreshing(false), 350);
        }
    };

    useEffect(() => {
        // `fetchData` is async and does IPC, so a round trip slower than the interval
        // would let polls overlap and interleave their state updates.
        let inFlight = false;
        const poll = async () => {
            if (inFlight) return;
            inFlight = true;
            try {
                await fetchData();
            } finally {
                inFlight = false;
            }
        };

        poll();
        const interval = setInterval(poll, 2000);
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        if (!VencordNative?.privacy?.onSecurityAlert) return;
        return VencordNative.privacy.onSecurityAlert((alert: SecurityAlert) => {
            setAlerts(prev => [alert, ...prev.filter(a => a.id !== alert.id)]);
        });
    }, []);

    useEffect(() => {
        setDiagnosticLogs(prev => {
            const withoutConfig = prev.filter(l => !l.startsWith("Loaded local disk config:"));
            return [...withoutConfig, `Loaded local disk config: ${selectedDns}.`];
        });
    }, [selectedDns]);

    const setHostRule = async (host: string, rule: HostRule) => {
        setHostRules(prev => ({ ...prev, [host]: rule }));
        if (VencordNative?.privacy?.setHostRule) {
            const updated = await VencordNative.privacy.setHostRule(host, rule);
            if (updated) setHostRules(updated);
        }
    };

    const clearHostRule = async (host: string) => {
        setHostRules(prev => {
            const next = { ...prev };
            delete next[host];
            return next;
        });
        if (VencordNative?.privacy?.clearHostRule) {
            const updated = await VencordNative.privacy.clearHostRule(host);
            if (updated) setHostRules(updated);
        }
    };

    const acknowledgeAlerts = async () => {
        setAlerts(prev => prev.map(a => ({ ...a, acknowledged: true })));
        if (VencordNative?.privacy?.acknowledgeAlerts) {
            await VencordNative.privacy.acknowledgeAlerts();
        }
    };

    const exportLogs = (fmt: "json" | "csv") => {
        let content: string;
        let mime: string;
        let ext: string;
        if (fmt === "csv") {
            const header = "timestamp,iso_time,outcome,category,action,domain,url";
            const rows = logs.map(l => {
                const iso = new Date(l.timestamp).toISOString();
                const esc = (v: string) => `"${String(v).replace(/"/g, "\"\"")}"`;
                return [l.timestamp, iso, l.outcome || "blocked", l.category, l.action, l.domain, l.url].map(v => esc(String(v))).join(",");
            });
            content = [header, ...rows].join("\n");
            mime = "text/csv";
            ext = "csv";
        } else {
            content = JSON.stringify(logs, null, 2);
            mime = "application/json";
            ext = "json";
        }
        try {
            const blob = new Blob([content], { type: mime });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `testcord-privacy-log-${Date.now()}.${ext}`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch {
            copyTextToClipboard(content);
        }
    };

    const toggleShield = async (key: keyof CoveredSurfacesState) => {
        const nextVal = !shields[key];
        setShields(prev => ({ ...prev, [key]: nextVal }));
        if (VencordNative?.privacy?.toggleShield) {
            await VencordNative.privacy.toggleShield(key as string, nextVal);
        }
    };

    const notifyDns = (message: string, type: Parameters<typeof showToast>[1] = Toasts?.Type?.MESSAGE, force?: boolean) => {
        if (force === false || (!force && !dnsSettings.showNotifications)) return;
        if (typeof showToast === "function") {
            showToast(message, type);
        }
    };

    const handleSelectDns = async (name: string) => {
        setSelectedDns(name);
        if (dnsSettings.secondaryProviderName === name) {
            setDnsSettings(prev => ({ ...prev, secondaryProviderName: null }));
        }
        setDiagnosticLogs(prev => [...prev, `Secure Connect now uses ${name}.`]);
        if (VencordNative?.privacy?.setDnsProvider) {
            const applied = await VencordNative.privacy.setDnsProvider(name);
            setDnsApplied(applied);
            if (applied) {
                setDnsError(null);
                notifyDns(`Encrypted DNS switched to ${name}.`, Toasts?.Type?.SUCCESS);
            } else if (typeof applied === "boolean" && dnsEngineEnabled) {
                setDiagnosticLogs(prev => [...prev, `[ERROR] ${name} could not be verified; the system resolver is still in use.`]);
                notifyDns(`${name} could not be reached. Using the system resolver.`, Toasts?.Type?.FAILURE);
            } else {
                notifyDns(`Selected ${name} for encrypted DNS.`, Toasts?.Type?.MESSAGE);
            }
            await fetchData();
        }
    };

    const handlePingLatencies = async () => {
        if (isPingingDns || !VencordNative?.privacy?.pingLatencies) return;
        setIsPingingDns(true);
        setDiagnosticLogs(prev => [...prev, "Benchmarking encrypted DoH provider latencies..."]);
        try {
            const results = await VencordNative.privacy.pingLatencies();
            if (results) {
                setDnsLatencies(results);
                const reachable = Object.entries(results)
                    .filter(([, rtt]) => rtt >= 0)
                    .sort((a, b) => a[1] - b[1]);
                if (reachable.length > 0) {
                    const [fastestName, fastestMs] = reachable[0];
                    setDiagnosticLogs(prev => [...prev, `Latency check complete (${reachable.length}/${Object.keys(results).length} reachable). Fastest: ${fastestName} (${fastestMs}ms).`]);
                } else {
                    setDiagnosticLogs(prev => [...prev, "[WARN] Latency check finished with no reachable DoH endpoints."]);
                }
            }
        } catch {
            setDiagnosticLogs(prev => [...prev, "[ERROR] Failed to benchmark DoH provider latencies."]);
        } finally {
            setIsPingingDns(false);
        }
    };

    const handleAddCustomDns = async (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        if (isSavingCustomDns || !VencordNative?.privacy?.addCustomDns) return;

        setCustomDnsError(null);
        setIsSavingCustomDns(true);
        try {
            const result = await VencordNative.privacy.addCustomDns(customDnsName, customDnsDoh, customDnsDot || undefined);
            if (!result?.ok) {
                setCustomDnsError(result?.error || "Could not add custom encrypted DNS endpoint.");
                return;
            }
            const addedName = customDnsName.trim();
            setCustomDnsName("");
            setCustomDnsDoh("");
            setCustomDnsDot("");
            setCustomDnsError(null);
            setDiagnosticLogs(prev => [...prev, `Custom encrypted DNS endpoint "${addedName}" saved and selected.`]);
            if (dnsEngineEnabled && !result.applied) {
                notifyDns(`Added ${addedName}, but verification failed. Using the system resolver.`, Toasts?.Type?.FAILURE);
            } else {
                notifyDns(`Added and selected ${addedName}.`, Toasts?.Type?.SUCCESS);
            }
            await fetchData();
        } catch {
            setCustomDnsError("Failed to save custom encrypted DNS endpoint.");
        } finally {
            setIsSavingCustomDns(false);
        }
    };

    const handleRemoveCustomDns = async (name: string) => {
        if (!VencordNative?.privacy?.removeCustomDns) return;
        const removed = await VencordNative.privacy.removeCustomDns(name);
        if (removed) {
            setDiagnosticLogs(prev => [...prev, `Removed custom DNS endpoint "${name}".`]);
            notifyDns(`Removed custom DNS endpoint ${name}.`, Toasts?.Type?.MESSAGE);
            await fetchData();
        }
    };

    const handleUpdateDnsSettings = async (patch: Partial<DnsSettingsState>, toastMessage?: string) => {
        const nextShowNotifications = patch.showNotifications ?? dnsSettings.showNotifications;
        setDnsSettings(prev => ({ ...prev, ...patch }));
        if (!VencordNative?.privacy?.updateDnsSettings) return;
        try {
            const updated = await VencordNative.privacy.updateDnsSettings(patch);
            if (updated) {
                setDnsSettings({
                    strictMode: updated.strictMode,
                    secondaryProviderName: updated.secondaryProviderName,
                    timeoutMs: updated.timeoutMs,
                    ttlMinutes: updated.ttlMinutes,
                    showNotifications: updated.showNotifications
                });
                if (typeof updated.applied === "boolean") setDnsApplied(updated.applied);
                if (toastMessage) {
                    notifyDns(toastMessage, Toasts?.Type?.SUCCESS, nextShowNotifications);
                }
                if (patch.strictMode !== undefined || patch.secondaryProviderName !== undefined || patch.ttlMinutes !== undefined) {
                    await fetchData();
                }
            }
        } catch {
            setDiagnosticLogs(prev => [...prev, "[ERROR] Failed to update resolver settings."]);
            notifyDns("Failed to update encrypted DNS settings.", Toasts?.Type?.FAILURE, nextShowNotifications);
        }
    };

    const formatDiagnosticLog = (log: any): string => {
        if (typeof log === "string") return log;
        if (log && typeof log.message === "string") {
            const prefix = typeof log.level === "string" ? `[${log.level.toUpperCase()}] ` : "";
            return `${prefix}${log.message}`;
        }
        return String(log);
    };

    const mergeDiagnosticLogs = (returned: unknown) => {
        if (!Array.isArray(returned)) return;
        setDiagnosticLogs(prev => {
            const merged = [...prev];
            for (const raw of returned) {
                const line = formatDiagnosticLog(raw);
                if (!merged.includes(line)) merged.push(line);
            }
            return merged.slice(-100);
        });
    };

    const handleRunDiagnostic = async (mode: "doh" | "dot" | "auto") => {
        setActiveTestBtn(mode);
        const logMsg = `Running ${mode.toUpperCase()} resolution test for ${selectedDns}...`;
        setDiagnosticLogs(prev => [...prev, logMsg]);
        if (VencordNative?.privacy?.runDiagnostic) {
            try {
                const returnedLogs = await VencordNative.privacy.runDiagnostic(mode);
                mergeDiagnosticLogs(returnedLogs);
            } catch {
                setDiagnosticLogs(prev => [...prev, "Diagnostic request failed."]);
            } finally {
                setActiveTestBtn(prev => (prev === mode ? null : prev));
            }
        } else {
            setActiveTestBtn(null);
        }
    };

    const handleStopDiagnostic = async () => {
        setActiveTestBtn(null);
        setDiagnosticLogs(prev => [...prev, "Diagnostic test stopped."]);
        if (VencordNative?.privacy?.stopDiagnostic) {
            try {
                const returnedLogs = await VencordNative.privacy.stopDiagnostic();
                mergeDiagnosticLogs(returnedLogs);
            } catch {
            }
        }
    };

    const handleClearDnsCache = async () => {
        setDnsCacheStats(prev => ({ ...prev, size: 0, hits: 0, misses: 0 }));
        setDiagnosticLogs(prev => [...prev, "Resolver LRU cache cleared."]);
        if (VencordNative?.privacy?.clearDnsCache) {
            const stats = await VencordNative.privacy.clearDnsCache();
            if (stats && typeof stats.size === "number") {
                setDnsCacheStats(stats);
            }
        }
    };

    const CORE_SHIELD_KEYS: Array<keyof CoveredSurfacesState> = [
        "scienceAnalytics", "metrics", "sentry", "tokenGuard",
        "webhookGuard", "remoteCodeGuard", "fetchXhrBeacon", "linkTrackerGuard"
    ];

    const coreShieldsOffCount = CORE_SHIELD_KEYS.filter(k => !shields[k]).length;

    const EXPERIMENTS: Array<{
        key: "experimentalTracing" | "experimentalRtcDiagnostics" | "experimentalRemoteLogging";
        title: string;
        description: string;
    }> = [
            {
                key: "experimentalTracing",
                title: "Block Tracing",
                description: "Blocks Discord first-party API requests ending in /tracing."
            },
            {
                key: "experimentalRtcDiagnostics",
                title: "Block RTC Diagnostics",
                description: "Blocks call-quality diagnostic reports without blocking voice signaling or media."
            },
            {
                key: "experimentalRemoteLogging",
                title: "Block Remote Logs",
                description: "Blocks Discord remote debug-log uploads. Local logs remain available."
            }
        ];

    const activeExperimentCount = EXPERIMENTS.filter(e => shields[e.key]).length;

    const coreSurfaceTags: Array<{ key: keyof CoveredSurfacesState; title: string; shortDesc: string; description: string; }> = [
        { key: "scienceAnalytics", title: "Science & Analytics", shortDesc: "Blocks /science telemetry", description: "Blocks Discord /science analytics and behavioral telemetry payloads." },
        { key: "metrics", title: "Metrics", shortDesc: "Blocks client metrics", description: "Blocks Discord client metrics and performance reporting endpoints." },
        { key: "sentry", title: "Sentry", shortDesc: "Drops crash reports", description: "Intercepts and drops outbound Sentry crash and error reports." },
        { key: "tokenGuard", title: "Token Guard", shortDesc: "Strips off-origin tokens", description: "Strips Authorization headers before they can be sent to non-Discord hosts." },
        { key: "webhookGuard", title: "Webhook Guard", shortDesc: "Logs outbound webhooks", description: "Monitors and logs outbound Discord webhook requests." },
        { key: "remoteCodeGuard", title: "Remote Code Guard", shortDesc: "Blocks suspicious scripts", description: "Monitors suspicious remote scripts and blocks known malicious signatures." },
        { key: "fetchXhrBeacon", title: "Fetch / XHR / Beacon", shortDesc: "Guards renderer calls", description: "Guards renderer-side fetch, XMLHttpRequest, and sendBeacon telemetry calls." },
        { key: "linkTrackerGuard", title: "Link Tracker Stripper", shortDesc: "Strips utm_* & fbclid", description: "Strips known tracking query parameters (utm_*, fbclid, etc.) from outbound URLs." }
    ];

    const breakdownStats: Array<{
        id: string;
        label: string;
        value: number;
        tone: string;
        detail: string;
        categories: string[];
    }> = [
        { id: "tracking", label: "Tracking", value: counters.tracking, tone: "blue", detail: "Blocked analytics, tracing, RTC diagnostics, and remote logs", categories: ["tracking", "tracing", "rtcDiagnostics", "remoteLogging"] },
        { id: "network", label: "Network", value: counters.network, tone: "neutral", detail: "All blocked network telemetry (includes Tracking, Metrics, and Sentry)", categories: ["tracking", "metrics", "sentry", "tracing", "rtcDiagnostics", "remoteLogging"] },
        { id: "tokens", label: "Tokens", value: counters.tokens, tone: counters.tokens > 0 ? "danger" : "neutral", detail: "Stripped off-origin Authorization headers", categories: ["tokens"] },
        { id: "webhooks", label: "Webhooks", value: counters.webhooks, tone: "neutral", detail: "Monitored outbound Discord webhook requests", categories: ["webhooks"] },
        { id: "remoteCode", label: "Remote code", value: counters.remoteCode, tone: counters.remoteCode > 0 ? "danger" : "neutral", detail: "Monitored or blocked suspicious remote script loads", categories: ["remoteCode"] },
        { id: "linkTracker", label: "Link trackers", value: counters.linkTracker, tone: "teal", detail: "Stripped outbound tracking query params (utm_*, fbclid, etc.)", categories: ["linkTracker"] }
    ];

    const activeCategoryStat = categoryFilter
        ? breakdownStats.find(stat => stat.id === categoryFilter) ?? null
        : null;

    const handleCategoryToggle = (id: string, scrollToEvents = false) => {
        const nextFilter = categoryFilter === id ? null : id;
        setCategoryFilter(nextFilter);
        setCurrentPage(1);
        if (scrollToEvents && nextFilter) {
            eventsCardRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
    };

    const currentProviderObj = dnsProviders[selectedDns] || { doh: "https://cloudflare-dns.com/dns-query", fallback: "1.1.1.1" };
    const totalMappedRoutes = outboundRoutes.length;
    const totalBlockedRoutes = outboundRoutes.reduce((acc, r) => acc + r.blockedCount, 0);

    const filteredLogs = logs.filter(log => {
        if (activeCategoryStat && !activeCategoryStat.categories.includes(log.category)) {
            return false;
        }
        if (!searchQuery) return true;
        const q = searchQuery.toLowerCase();
        const title = getEventTitle(log).toLowerCase();
        return (
            log.domain.toLowerCase().includes(q) ||
            log.url.toLowerCase().includes(q) ||
            log.category.toLowerCase().includes(q) ||
            title.includes(q)
        );
    });

    const groupedLogs = (() => {
        const map = new Map<string, { rep: BlockedLog; count: number; members: BlockedLog[]; }>();
        for (const log of filteredLogs) {
            const key = `${log.domain}\u0000${log.action}`;
            const existing = map.get(key);
            if (existing) {
                existing.count++;
                existing.members.push(log);
            } else {
                map.set(key, { rep: log, count: 1, members: [log] });
            }
        }
        return Array.from(map.values()).sort((a, b) => b.rep.timestamp - a.rep.timestamp);
    })();

    const totalPages = Math.max(1, Math.ceil(groupedLogs.length / LOGS_PER_PAGE));
    const safePage = Math.min(currentPage, totalPages);
    const paginatedGroups = groupedLogs.slice((safePage - 1) * LOGS_PER_PAGE, safePage * LOGS_PER_PAGE);

    const handleSearchChange = (val: string) => {
        setSearchQuery(val);
        setCurrentPage(1);
    };

    const toggleNoTrack = () => {
        settings.plugins.NoTrack.disableAnalytics = !noTrackOn;
    };

    const toggleDns = async () => {
        const next = !dnsEngineEnabled;
        setDnsEngineEnabled(next);
        if (VencordNative?.privacy?.setDnsEnabled) {
            try {
                const applied = await VencordNative.privacy.setDnsEnabled(next);
                if (typeof applied === "boolean") {
                    setDnsEngineEnabled(applied);
                    setDnsApplied(applied);
                    if (next && !applied) {
                        setDiagnosticLogs(prev => [...prev, `[ERROR] ${selectedDns} could not be reached. Encrypted DNS stays disabled, the system resolver is in use.`]);
                        notifyDns(`${selectedDns} could not be reached. Encrypted DNS stays disabled.`, Toasts?.Type?.FAILURE);
                    } else if (next) {
                        setDiagnosticLogs(prev => [...prev, `Encrypted DNS applied using ${selectedDns}.`]);
                        notifyDns(`Encrypted DNS enabled with ${selectedDns}.`, Toasts?.Type?.SUCCESS);
                    } else {
                        setDiagnosticLogs(prev => [...prev, "Encrypted DNS disabled; the app is using the system resolver."]);
                        notifyDns("Encrypted DNS disabled.", Toasts?.Type?.MESSAGE);
                    }
                    await fetchData();
                }
            } catch (err) {
                console.error("[Privacy] Failed to toggle DNS", err);
                setDiagnosticLogs(prev => [...prev, "[ERROR] Failed to change the encrypted DNS setting."]);
                notifyDns("Failed to update encrypted DNS.", Toasts?.Type?.FAILURE);
            }
        }
    };

    const dnsStatus = dnsApplied
        ? (dnsSettings.strictMode ? "Applied (strict DoH only)" : "Applied (OS DNS fallback)")
        : dnsEngineEnabled
            ? `Unavailable — ${dnsError || "provider unreachable"}`
            : "Disabled (system resolver)";

    const customProviderEntries = Object.entries(dnsProviders).filter(([, cfg]) => cfg.custom === true);
    const secondaryCandidates = Object.keys(dnsProviders).filter(name => name !== selectedDns);
    const selectedLatency = getLatencyBadge(dnsLatencies[selectedDns]);

    const isFullyProtected = noTrackOn && dnsApplied && coreShieldsOffCount === 0;
    const unacknowledgedAlerts = alerts.filter(a => !a.acknowledged);

    const openAllowedRequestsModal = (initialRoute: string) => {
        openModal(modalProps => (
            <AllowedRequestsModal
                modalProps={modalProps}
                initialRoute={initialRoute}
                initialLogs={allowedLogs}
                outboundRoutes={outboundRoutes}
                onClearLogs={async () => {
                    if (VencordNative?.privacy?.clearAllowedLogs) {
                        await VencordNative.privacy.clearAllowedLogs();
                        setAllowedLogs([]);
                    }
                }}
            />
        ));
    };

    function openGuardEventDetails(selectedBlock: BlockedLog) {
        openModal(modalProps => (
            <GuardEventDetailsModal
                modalProps={modalProps}
                selectedBlock={selectedBlock}
                initialHostRule={hostRules[selectedBlock.domain]}
                onSetHostRule={setHostRule}
                onClearHostRule={clearHostRule}
            />
        ));
    }

    const activeCoreShieldCount = CORE_SHIELD_KEYS.length - coreShieldsOffCount;
    const hostRuleEntries = Object.entries(hostRules);

    return (
        <SettingsTab>
            <div className="ps-command-center">
                {ipcError && (
                    <div className="ps-alert-banner" role="alert">
                        <div className="ps-alert-banner-head">
                            <div className="ps-alert-banner-title">
                                <span className="ps-alert-banner-icon">⚠</span>
                                Connection issue
                            </div>
                        </div>
                        <div className="ps-alert-list">
                            <div className="ps-alert-item">
                                <div className="ps-alert-msg">
                                    Couldn't reach the privacy service — the data below may be stale. Retrying automatically.
                                </div>
                            </div>
                        </div>
                    </div>
                )}

                {unacknowledgedAlerts.length > 0 && (
                    <div className="ps-alert-banner" role="alert">
                        <div className="ps-alert-banner-head">
                            <div className="ps-alert-banner-title">
                                <span className="ps-alert-banner-icon">⚠</span>
                                Security alert ({unacknowledgedAlerts.length})
                            </div>
                            <button type="button" className="ps-alert-dismiss" onClick={acknowledgeAlerts}>
                                Dismiss all
                            </button>
                        </div>
                        <div className="ps-alert-list">
                            {unacknowledgedAlerts.slice(0, 4).map(a => (
                                <div key={a.id} className="ps-alert-item">
                                    <div className="ps-alert-msg">{a.message}</div>
                                    <div className="ps-alert-meta">
                                        <span className="ps-mono">{a.domain}</span>
                                        <span className="ps-alert-time">{formatTimeAgo(a.timestamp)}</span>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                <Card className="ps-card ps-overview-card">
                    <div className="ps-overview-header">
                        <div className="ps-overview-heading">
                            <div className="ps-header-title-group">
                                <h2 className="ps-card-title-text">Privacy &amp; Security</h2>
                                <span className={`ps-badge ${isFullyProtected ? "ps-badge-green" : "ps-badge-amber"}`}>
                                    <span className="ps-badge-dot" />
                                    {isFullyProtected ? "Protected" : "Partial"}
                                </span>
                                <button
                                    type="button"
                                    className={`ps-live-refresh${isRefreshing ? " ps-live-refresh-spinning" : ""}`}
                                    onClick={handleManualRefresh}
                                    title="Auto-refreshing every 2s — click to refresh now"
                                    aria-label="Refresh privacy telemetry and DNS status"
                                >
                                    <svg
                                        className="ps-live-refresh-icon"
                                        width="12"
                                        height="12"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2.2"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                        aria-hidden="true"
                                    >
                                        <polyline points="23 4 23 10 17 10" />
                                        <polyline points="1 20 1 14 7 14" />
                                        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                                    </svg>
                                    <span>{isRefreshing ? "Syncing" : "Live"}</span>
                                </button>
                            </div>
                            <div className="ps-card-subtitle">
                                Live telemetry blocking, credential protection, and encrypted DNS. Changes apply immediately and persist across restarts.
                            </div>
                        </div>

                        <div className="ps-quick-controls">
                            <button
                                type="button"
                                role="switch"
                                aria-checked={noTrackOn}
                                aria-label="Toggle No Tracking"
                                className={`ps-quick-toggle${noTrackOn ? " ps-quick-toggle-active" : ""}`}
                                onClick={toggleNoTrack}
                                title="Block Discord analytics, metrics, Sentry crash reporting and telemetry."
                            >
                                <span className="ps-quick-toggle-text">
                                    <span className="ps-quick-toggle-title">No Tracking</span>
                                    <span className="ps-quick-toggle-state">{noTrackOn ? "Blocking telemetry" : "Paused"}</span>
                                </span>
                                <span className={`ps-toggle-switch${noTrackOn ? " ps-toggle-switch-on" : ""}`} aria-hidden="true">
                                    <span className="ps-toggle-knob" />
                                </span>
                            </button>

                            <button
                                type="button"
                                role="switch"
                                aria-checked={dnsEngineEnabled}
                                aria-label="Toggle Encrypted DNS"
                                className={`ps-quick-toggle${dnsEngineEnabled ? " ps-quick-toggle-active" : ""}`}
                                onClick={toggleDns}
                                title={dnsSettings.strictMode
                                    ? `Resolve client hosts strictly through ${selectedDns} over encrypted DoH.`
                                    : `Resolve client hosts through ${selectedDns} with system DNS fallback.`}
                            >
                                <span className="ps-quick-toggle-text">
                                    <span className="ps-quick-toggle-title">Encrypted DNS</span>
                                    <span className="ps-quick-toggle-state">
                                        {dnsApplied ? selectedDns : dnsEngineEnabled ? "Unavailable" : "System resolver"}
                                    </span>
                                </span>
                                <span className={`ps-toggle-switch${dnsEngineEnabled ? " ps-toggle-switch-on" : ""}`} aria-hidden="true">
                                    <span className="ps-toggle-knob" />
                                </span>
                            </button>
                        </div>
                    </div>

                    <div className="ps-metrics-band">
                        <div className="ps-kpi-primary-grid">
                            <div className="ps-kpi-card ps-hero-green">
                                <span className="ps-kpi-value">{counters.totalBlocked}</span>
                                <span className="ps-kpi-label">Total blocked</span>
                            </div>
                            <div className="ps-kpi-card ps-hero-amber">
                                <span className="ps-kpi-value">{counters.totalStripped}</span>
                                <span className="ps-kpi-label">Headers stripped</span>
                            </div>
                        </div>

                        <div className="ps-kpi-breakdown-grid">
                            {breakdownStats.map(stat => {
                                const isActive = categoryFilter === stat.id;
                                return (
                                    <button
                                        key={stat.id}
                                        type="button"
                                        aria-pressed={isActive}
                                        className={`ps-stat-chip ps-stat-tone-${stat.tone}${isActive ? " ps-stat-chip-active" : ""}`}
                                        onClick={() => handleCategoryToggle(stat.id, true)}
                                        title={isActive
                                            ? `${stat.detail} — click to clear filter`
                                            : `${stat.detail} — click to filter guard events`}
                                    >
                                        <span className="ps-stat-chip-label">
                                            <span className="ps-stat-dot" />
                                            {stat.label}
                                        </span>
                                        <span className="ps-stat-chip-value">{stat.value}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </Card>

                <div className="ps-main-layout">
                    <div className="ps-main-left-col" ref={eventsCardRef}>
                        <Card className="ps-card">
                            <div className="ps-card-header">
                                <div className="ps-header-title-group">
                                    <h2 className="ps-card-title-text">Recent Guard Events</h2>
                                    {activeCategoryStat && (
                                        <button
                                            type="button"
                                            className="ps-filter-chip"
                                            onClick={() => {
                                                setCategoryFilter(null);
                                                setCurrentPage(1);
                                            }}
                                            title="Clear category filter"
                                        >
                                            {activeCategoryStat.label}
                                            <span aria-hidden="true">✕</span>
                                        </button>
                                    )}
                                </div>
                                <span className="ps-header-meta">
                                    {logs.length}/{maxLogs} buffered
                                </span>
                            </div>

                            <div className="ps-events-toolbar-row">
                                <div className="ps-search-wrapper">
                                    <input
                                        type="text"
                                        className="ps-search-input"
                                        placeholder="Filter events, domain, URL..."
                                        value={searchQuery}
                                        onChange={e => handleSearchChange(e.target.value)}
                                    />
                                    {searchQuery && (
                                        <button
                                            type="button"
                                            className="ps-search-clear"
                                            onClick={() => handleSearchChange("")}
                                            aria-label="Clear filter"
                                        >
                                            ✕
                                        </button>
                                    )}
                                </div>

                                <div className="ps-custom-select-wrapper ps-category-select" ref={categorySelectRef} title="Filter guard events by category">
                                    <button
                                        type="button"
                                        aria-haspopup="listbox"
                                        aria-expanded={isCategoryOpen}
                                        className={`ps-custom-select-trigger ps-select-compact ${isCategoryOpen ? "ps-custom-select-open" : ""}`}
                                        onClick={() => setIsCategoryOpen(prev => !prev)}
                                        aria-label="Filter events by category"
                                    >
                                        <span className="ps-custom-select-value">
                                            {activeCategoryStat ? activeCategoryStat.label : "All categories"}
                                        </span>
                                        <svg
                                            className={`ps-custom-select-chevron ${isCategoryOpen ? "ps-chevron-rotated" : ""}`}
                                            width="13"
                                            height="13"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                        >
                                            <polyline points="6 9 12 15 18 9" />
                                        </svg>
                                    </button>

                                    {isCategoryOpen && (
                                        <div className="ps-custom-select-menu" role="listbox">
                                            <button
                                                type="button"
                                                role="option"
                                                aria-selected={categoryFilter === null}
                                                className={`ps-custom-select-item ${categoryFilter === null ? "ps-custom-select-item-selected" : ""}`}
                                                onClick={() => {
                                                    setCategoryFilter(null);
                                                    setCurrentPage(1);
                                                    setIsCategoryOpen(false);
                                                }}
                                            >
                                                <span>All categories</span>
                                                {categoryFilter === null && (
                                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                        <polyline points="20 6 9 17 4 12" />
                                                    </svg>
                                                )}
                                            </button>
                                            {breakdownStats.map(stat => {
                                                const isSelected = categoryFilter === stat.id;
                                                return (
                                                    <button
                                                        type="button"
                                                        role="option"
                                                        aria-selected={isSelected}
                                                        key={stat.id}
                                                        className={`ps-custom-select-item ${isSelected ? "ps-custom-select-item-selected" : ""}`}
                                                        onClick={() => {
                                                            setCategoryFilter(stat.id);
                                                            setCurrentPage(1);
                                                            setIsCategoryOpen(false);
                                                        }}
                                                    >
                                                        <span>{stat.label}</span>
                                                        <span className="ps-select-item-count">{stat.value}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>

                                <div className="ps-custom-select-wrapper ps-limit-select" ref={limitSelectRef} title="Maximum recent blocked events kept in audit memory">
                                    <button
                                        type="button"
                                        aria-haspopup="listbox"
                                        aria-expanded={isLimitOpen}
                                        className={`ps-custom-select-trigger ps-select-compact ${isLimitOpen ? "ps-custom-select-open" : ""}`}
                                        onClick={() => setIsLimitOpen(prev => !prev)}
                                        aria-label="Block log buffer limit"
                                    >
                                        <span className="ps-custom-select-value">
                                            {LIMIT_OPTIONS.find(o => o.value === maxLogs)?.label || `${maxLogs} logs`}
                                        </span>
                                        <svg
                                            className={`ps-custom-select-chevron ${isLimitOpen ? "ps-chevron-rotated" : ""}`}
                                            width="13"
                                            height="13"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                        >
                                            <polyline points="6 9 12 15 18 9" />
                                        </svg>
                                    </button>

                                    {isLimitOpen && (
                                        <div className="ps-custom-select-menu" role="listbox">
                                            {LIMIT_OPTIONS.map(option => {
                                                const isSelected = option.value === maxLogs;
                                                return (
                                                    <button
                                                        type="button"
                                                        role="option"
                                                        aria-selected={isSelected}
                                                        key={option.value}
                                                        className={`ps-custom-select-item ${isSelected ? "ps-custom-select-item-selected" : ""}`}
                                                        onClick={() => {
                                                            handleMaxLogsChange(option.value);
                                                            setIsLimitOpen(false);
                                                        }}
                                                    >
                                                        <span>{option.label}</span>
                                                        {isSelected && (
                                                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                                <polyline points="20 6 9 17 4 12" />
                                                            </svg>
                                                        )}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="ps-recent-blocks-stack">
                                {paginatedGroups.length > 0 ? (
                                    paginatedGroups.map(group => {
                                        const log = group.rep;
                                        const repLabel = hostReputationLabel(log.domain);
                                        const rule = hostRules[log.domain];
                                        const outcome = log.outcome || "blocked";
                                        return (
                                            <div
                                                key={log.id}
                                                className="ps-block-card-amber"
                                                data-outcome={outcome}
                                                role="button"
                                                tabIndex={0}
                                                onClick={() => openGuardEventDetails(log)}
                                                onKeyDown={e => {
                                                    if (e.key === "Enter" || e.key === " ") {
                                                        e.preventDefault();
                                                        openGuardEventDetails(log);
                                                    }
                                                }}
                                            >
                                                <div className="ps-block-left">
                                                    <div className="ps-block-event-title">
                                                        {getEventTitle(log)}
                                                        {group.count > 1 && (
                                                            <span className="ps-block-count-badge">×{group.count}</span>
                                                        )}
                                                    </div>
                                                    <div className="ps-block-event-sub">
                                                        {log.domain}
                                                        <span className={`ps-rep-tag ps-rep-${repTagClass(log.domain)}`}>{repLabel}</span>
                                                        {rule && (
                                                            <span className={`ps-rule-tag ps-rule-${rule}`}>{rule === "allow" ? "Token forwarding allowed" : "Always blocked"}</span>
                                                        )}
                                                    </div>
                                                    <div className="ps-block-event-url" title={log.url}>{log.url}</div>
                                                </div>
                                                <div className="ps-block-right">
                                                    <span className={`ps-block-category-tag ps-outcome-${outcome}`}>{log.outcome || log.category}</span>
                                                    <div className="ps-block-time">{formatTimeAgo(log.timestamp)}</div>
                                                </div>
                                            </div>
                                        );
                                    })
                                ) : (
                                    <div className="ps-no-results">
                                        {loading
                                            ? "Loading guard events..."
                                            : searchQuery || activeCategoryStat
                                                ? "No matching guard events."
                                                : "No guard events recorded yet."}
                                    </div>
                                )}
                            </div>

                            <div className="ps-pagination-footer">
                                <div className="ps-export-actions">
                                    <button
                                        type="button"
                                        className="ps-export-btn"
                                        disabled={logs.length === 0}
                                        onClick={() => exportLogs("json")}
                                        title="Export the full log as JSON"
                                    >
                                        Export JSON
                                    </button>
                                    <button
                                        type="button"
                                        className="ps-export-btn"
                                        disabled={logs.length === 0}
                                        onClick={() => exportLogs("csv")}
                                        title="Export the full log as CSV"
                                    >
                                        Export CSV
                                    </button>
                                </div>
                                <div className="ps-pagination-controls">
                                    <button
                                        type="button"
                                        className="ps-page-btn"
                                        disabled={safePage <= 1}
                                        onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                    >
                                        Prev
                                    </button>
                                    <span className="ps-page-label">Page</span>
                                    <input
                                        type="number"
                                        className="ps-page-input"
                                        aria-label="Page number"
                                        min={1}
                                        max={totalPages}
                                        value={safePage}
                                        onChange={e => {
                                            const val = parseInt(e.target.value, 10);
                                            if (!isNaN(val)) {
                                                setCurrentPage(Math.max(1, Math.min(totalPages, val)));
                                            }
                                        }}
                                    />
                                    <span className="ps-page-info">of {totalPages}</span>
                                    <button
                                        type="button"
                                        className="ps-page-btn"
                                        disabled={safePage >= totalPages}
                                        onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                    >
                                        Next
                                    </button>
                                </div>
                            </div>
                        </Card>
                    </div>

                    <div className="ps-main-right-col">
                        <Card className="ps-card">
                            <div className="ps-card-header">
                                <div className="ps-header-title-group">
                                    <h2 className="ps-card-title-text">Secure Connect</h2>
                                    <span className={`ps-badge ${dnsApplied ? "ps-badge-green" : dnsEngineEnabled ? "ps-badge-amber" : "ps-badge-muted"}`}>
                                        {dnsApplied ? "Active" : dnsEngineEnabled ? "Unavailable" : "Disabled"}
                                    </span>
                                    {dnsSettings.strictMode && (
                                        <span className="ps-badge ps-badge-xs ps-badge-blue">Strict</span>
                                    )}
                                </div>
                                <div className="ps-card-header-actions">
                                    <button
                                        type="button"
                                        className="ps-btn ps-btn-compact ps-btn-subtle"
                                        disabled={isPingingDns}
                                        onClick={handlePingLatencies}
                                        title="Measure encrypted DoH response times for all providers"
                                    >
                                        {isPingingDns ? "Pinging..." : "Ping"}
                                    </button>
                                    <button type="button" className="ps-btn ps-btn-compact ps-btn-subtle" onClick={handleClearDnsCache}>
                                        Clear Cache
                                    </button>
                                </div>
                            </div>
                            <div className="ps-card-subtitle">
                                Encrypted DNS resolver configuration, live cache telemetry, and connection diagnostics.
                            </div>

                            <div className="ps-secure-connect-grid">
                                <div className="ps-form-group" ref={selectRef}>
                                    <label className="ps-label" htmlFor="ps-dns-provider-trigger">DNS provider</label>
                                    <div className="ps-custom-select-wrapper">
                                        <button
                                            id="ps-dns-provider-trigger"
                                            type="button"
                                            aria-haspopup="listbox"
                                            aria-expanded={isDnsOpen}
                                            className={`ps-custom-select-trigger ${isDnsOpen ? "ps-custom-select-open" : ""}`}
                                            onClick={() => setIsDnsOpen(prev => !prev)}
                                        >
                                            <span className="ps-select-trigger-main">
                                                <span className="ps-custom-select-value">{selectedDns}</span>
                                                {selectedLatency && (
                                                    <span className={`ps-latency-pill ps-latency-${selectedLatency.tone}`}>
                                                        {selectedLatency.text}
                                                    </span>
                                                )}
                                            </span>
                                            <svg
                                                className={`ps-custom-select-chevron ${isDnsOpen ? "ps-chevron-rotated" : ""}`}
                                                width="16"
                                                height="16"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                            >
                                                <polyline points="6 9 12 15 18 9" />
                                            </svg>
                                        </button>

                                        {isDnsOpen && (
                                            <div className="ps-custom-select-menu" role="listbox">
                                                {Object.entries(dnsProviders).map(([name, cfg]) => {
                                                    const isSelected = name === selectedDns;
                                                    const latency = getLatencyBadge(dnsLatencies[name]);
                                                    return (
                                                        <div key={name} className="ps-custom-select-row">
                                                            <button
                                                                type="button"
                                                                role="option"
                                                                aria-selected={isSelected}
                                                                className={`ps-custom-select-item ${isSelected ? "ps-custom-select-item-selected" : ""}`}
                                                                onClick={() => {
                                                                    handleSelectDns(name);
                                                                    setIsDnsOpen(false);
                                                                }}
                                                            >
                                                                <span className="ps-select-item-main">
                                                                    <span className="ps-custom-select-value">{name}</span>
                                                                    {cfg.custom && (
                                                                        <span className="ps-badge ps-badge-xs ps-badge-blue">Custom</span>
                                                                    )}
                                                                </span>
                                                                <span className="ps-select-item-meta">
                                                                    {latency && (
                                                                        <span className={`ps-latency-pill ps-latency-${latency.tone}`}>
                                                                            {latency.text}
                                                                        </span>
                                                                    )}
                                                                    {isSelected && (
                                                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                                            <polyline points="20 6 9 17 4 12" />
                                                                        </svg>
                                                                    )}
                                                                </span>
                                                            </button>
                                                            {cfg.custom && (
                                                                <button
                                                                    type="button"
                                                                    className="ps-select-delete-btn"
                                                                    aria-label={`Remove custom provider ${name}`}
                                                                    title={`Remove ${name}`}
                                                                    onClick={() => handleRemoveCustomDns(name)}
                                                                >
                                                                    ✕
                                                                </button>
                                                            )}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                <div className="ps-meta-table">
                                    <div className="ps-meta-row">
                                        <span className="ps-meta-label">Engine</span>
                                        <span className="ps-meta-val">Electron DoH (Main)</span>
                                    </div>
                                    <div className="ps-meta-row">
                                        <span className="ps-meta-label">Status</span>
                                        <span className="ps-meta-val ps-meta-ellipsis" title={dnsStatus}>{dnsStatus}</span>
                                    </div>
                                    <div className="ps-meta-row">
                                        <span className="ps-meta-label">Endpoint</span>
                                        <span className="ps-meta-val ps-meta-truncate" title={currentProviderObj.doh}>{currentProviderObj.doh}</span>
                                    </div>
                                    {dnsSettings.secondaryProviderName && (
                                        <div className="ps-meta-row">
                                            <span className="ps-meta-label">Backup</span>
                                            <span className="ps-meta-val ps-meta-ellipsis" title={dnsSettings.secondaryProviderName}>{dnsSettings.secondaryProviderName}</span>
                                        </div>
                                    )}
                                    <div className="ps-meta-row">
                                        <span className="ps-meta-label">Cache</span>
                                        <span className="ps-meta-val">{dnsCacheStats.size}/{dnsCacheStats.maxCapacity} entries · {dnsCacheStats.hits} hits / {dnsCacheStats.misses} misses</span>
                                    </div>
                                </div>

                                <div className="ps-sc-actions">
                                    <div className="ps-sc-test-group">
                                        <button
                                            type="button"
                                            className={`ps-btn ${activeTestBtn === "doh" ? "ps-btn-active-blue" : ""}`}
                                            onClick={() => handleRunDiagnostic("doh")}
                                        >
                                            Test DoH
                                        </button>
                                        <button
                                            type="button"
                                            className={`ps-btn ${activeTestBtn === "dot" ? "ps-btn-active-blue" : ""}`}
                                            onClick={() => handleRunDiagnostic("dot")}
                                        >
                                            Test DoT
                                        </button>
                                        <button
                                            type="button"
                                            className={`ps-btn ${activeTestBtn === "auto" ? "ps-btn-active-blue" : ""}`}
                                            onClick={() => handleRunDiagnostic("auto")}
                                        >
                                            Auto Test
                                        </button>
                                    </div>
                                    <button
                                        type="button"
                                        className={`ps-btn ${activeTestBtn ? "ps-btn-stop" : "ps-btn-subtle"}`}
                                        disabled={!activeTestBtn}
                                        onClick={handleStopDiagnostic}
                                    >
                                        Stop
                                    </button>
                                </div>

                                <div className="ps-terminal-shell">
                                    <div className="ps-terminal-header">
                                        <span className="ps-terminal-title">Diagnostics Console</span>
                                        <span className="ps-terminal-count">{diagnosticLogs.length} {diagnosticLogs.length === 1 ? "line" : "lines"}</span>
                                    </div>
                                    <div className="ps-terminal-box">
                                        {diagnosticLogs.slice(-20).map((line, idx) => (
                                            <div key={idx} className="ps-terminal-line">{line}</div>
                                        ))}
                                    </div>
                                </div>

                                <div className="ps-sc-disclosures">
                                    <div className="ps-disclosure">
                                        <button
                                            type="button"
                                            className="ps-disclosure-trigger"
                                            aria-expanded={customDnsExpanded}
                                            onClick={() => setCustomDnsExpanded(prev => !prev)}
                                        >
                                            <span className="ps-disclosure-title">
                                                Custom Encrypted Endpoint
                                                <span className={`ps-badge ps-badge-xs ${customProviderEntries.length > 0 ? "ps-badge-blue" : "ps-badge-muted"}`}>
                                                    {customProviderEntries.length > 0
                                                        ? `${customProviderEntries.length} custom`
                                                        : "DoH / DoT"}
                                                </span>
                                            </span>
                                            <svg
                                                className={`ps-custom-select-chevron ${customDnsExpanded ? "ps-chevron-rotated" : ""}`}
                                                width="14"
                                                height="14"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                            >
                                                <polyline points="6 9 12 15 18 9" />
                                            </svg>
                                        </button>

                                        {customDnsExpanded && (
                                            <div className="ps-disclosure-body">
                                                <form className="ps-custom-dns-form" onSubmit={handleAddCustomDns}>
                                                    <div className="ps-custom-dns-row">
                                                        <input
                                                            type="text"
                                                            className="ps-search-input ps-dns-text-input"
                                                            placeholder="Name (e.g. NextDNS)"
                                                            aria-label="Custom DNS provider name"
                                                            value={customDnsName}
                                                            onChange={e => {
                                                                setCustomDnsName(e.target.value);
                                                                if (customDnsError) setCustomDnsError(null);
                                                            }}
                                                        />
                                                        <input
                                                            type="text"
                                                            className="ps-search-input ps-dns-text-input"
                                                            placeholder="DoT hostname (optional)"
                                                            aria-label="Custom DoT hostname"
                                                            value={customDnsDot}
                                                            onChange={e => {
                                                                setCustomDnsDot(e.target.value);
                                                                if (customDnsError) setCustomDnsError(null);
                                                            }}
                                                        />
                                                    </div>
                                                    <div className="ps-custom-dns-submit-row">
                                                        <input
                                                            type="url"
                                                            className="ps-search-input ps-dns-text-input"
                                                            placeholder="https://dns.example.com/dns-query"
                                                            aria-label="Custom HTTPS DoH endpoint URL"
                                                            value={customDnsDoh}
                                                            onChange={e => {
                                                                setCustomDnsDoh(e.target.value);
                                                                if (customDnsError) setCustomDnsError(null);
                                                            }}
                                                        />
                                                        <button
                                                            type="submit"
                                                            className="ps-btn ps-btn-active-blue ps-dns-add-btn"
                                                            disabled={isSavingCustomDns || !customDnsName.trim() || !customDnsDoh.trim()}
                                                        >
                                                            {isSavingCustomDns ? "Saving..." : "Add & Use"}
                                                        </button>
                                                    </div>
                                                    {customDnsError && (
                                                        <div className="ps-dns-form-error" role="alert">{customDnsError}</div>
                                                    )}
                                                </form>

                                                {customProviderEntries.length > 0 && (
                                                    <div className="ps-custom-dns-list">
                                                        {customProviderEntries.map(([name, cfg]) => (
                                                            <div key={name} className="ps-host-rule-row">
                                                                <div className="ps-custom-dns-item-info">
                                                                    <span className="ps-host-rule-domain">{name}</span>
                                                                    <span className="ps-custom-dns-item-url ps-mono" title={cfg.doh}>{cfg.doh}</span>
                                                                </div>
                                                                <button
                                                                    type="button"
                                                                    className="ps-btn ps-btn-compact ps-btn-subtle"
                                                                    onClick={() => handleRemoveCustomDns(name)}
                                                                >
                                                                    Remove
                                                                </button>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>

                                    <div className="ps-disclosure">
                                        <button
                                            type="button"
                                            className="ps-disclosure-trigger"
                                            aria-expanded={dnsSettingsExpanded}
                                            onClick={() => setDnsSettingsExpanded(prev => !prev)}
                                        >
                                            <span className="ps-disclosure-title">
                                                Resolver Settings
                                                <span className={`ps-badge ps-badge-xs ${dnsSettings.strictMode ? "ps-badge-blue" : "ps-badge-muted"}`}>
                                                    {dnsSettings.strictMode ? "Strict" : "Auto"} · {formatTimeoutLabel(dnsSettings.timeoutMs)}
                                                </span>
                                            </span>
                                            <svg
                                                className={`ps-custom-select-chevron ${dnsSettingsExpanded ? "ps-chevron-rotated" : ""}`}
                                                width="14"
                                                height="14"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2"
                                                strokeLinecap="round"
                                                strokeLinejoin="round"
                                            >
                                                <polyline points="6 9 12 15 18 9" />
                                            </svg>
                                        </button>

                                        {dnsSettingsExpanded && (
                                            <div className="ps-disclosure-body">
                                                <button
                                                    type="button"
                                                    role="switch"
                                                    aria-checked={dnsSettings.strictMode}
                                                    aria-label="Toggle strict encrypted DNS mode"
                                                    className={`ps-toggle-row ps-toggle-row-compact${dnsSettings.strictMode ? " ps-toggle-row-warning" : ""}`}
                                                    onClick={() => handleUpdateDnsSettings(
                                                        { strictMode: !dnsSettings.strictMode },
                                                        !dnsSettings.strictMode
                                                            ? "Strict encrypted DNS enabled."
                                                            : "Automatic encrypted DNS mode restored."
                                                    )}
                                                >
                                                    <span className="ps-toggle-info">
                                                        <span className="ps-toggle-title-row">
                                                            <span className="ps-toggle-title">Strict encrypted mode</span>
                                                            <span className={`ps-badge ps-badge-xs ${dnsSettings.strictMode ? "ps-badge-blue" : "ps-badge-muted"}`}>
                                                                No plaintext fallback
                                                            </span>
                                                        </span>
                                                        <span className="ps-toggle-desc">Refuse fallback to unencrypted system DNS. Lookups fail if DoH is unreachable.</span>
                                                    </span>
                                                    <span className={`ps-toggle-switch${dnsSettings.strictMode ? " ps-toggle-switch-on" : ""}`} aria-hidden="true">
                                                        <span className="ps-toggle-knob" />
                                                    </span>
                                                </button>

                                                <div className="ps-dns-setting-block" ref={secondarySelectRef}>
                                                    <div className="ps-dns-setting-head">
                                                        <label className="ps-label" htmlFor="ps-secondary-dns-trigger">Backup DoH provider</label>
                                                        <span className="ps-dns-setting-hint">Optional encrypted failover</span>
                                                    </div>
                                                    <div className="ps-custom-select-wrapper">
                                                        <button
                                                            id="ps-secondary-dns-trigger"
                                                            type="button"
                                                            aria-haspopup="listbox"
                                                            aria-expanded={isSecondaryDnsOpen}
                                                            className={`ps-custom-select-trigger ps-select-compact ${isSecondaryDnsOpen ? "ps-custom-select-open" : ""}`}
                                                            onClick={() => setIsSecondaryDnsOpen(prev => !prev)}
                                                        >
                                                            <span className="ps-custom-select-value">
                                                                {dnsSettings.secondaryProviderName || "None (primary only)"}
                                                            </span>
                                                            <svg
                                                                className={`ps-custom-select-chevron ${isSecondaryDnsOpen ? "ps-chevron-rotated" : ""}`}
                                                                width="14"
                                                                height="14"
                                                                viewBox="0 0 24 24"
                                                                fill="none"
                                                                stroke="currentColor"
                                                                strokeWidth="2"
                                                                strokeLinecap="round"
                                                                strokeLinejoin="round"
                                                            >
                                                                <polyline points="6 9 12 15 18 9" />
                                                            </svg>
                                                        </button>

                                                        {isSecondaryDnsOpen && (
                                                            <div className="ps-custom-select-menu" role="listbox">
                                                                <button
                                                                    type="button"
                                                                    role="option"
                                                                    aria-selected={dnsSettings.secondaryProviderName === null}
                                                                    className={`ps-custom-select-item ${dnsSettings.secondaryProviderName === null ? "ps-custom-select-item-selected" : ""}`}
                                                                    onClick={() => {
                                                                        handleUpdateDnsSettings({ secondaryProviderName: null });
                                                                        setIsSecondaryDnsOpen(false);
                                                                    }}
                                                                >
                                                                    <span>None (primary only)</span>
                                                                    {dnsSettings.secondaryProviderName === null && (
                                                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                                            <polyline points="20 6 9 17 4 12" />
                                                                        </svg>
                                                                    )}
                                                                </button>
                                                                {secondaryCandidates.map(name => {
                                                                    const isSelected = dnsSettings.secondaryProviderName === name;
                                                                    const latency = getLatencyBadge(dnsLatencies[name]);
                                                                    return (
                                                                        <button
                                                                            type="button"
                                                                            role="option"
                                                                            aria-selected={isSelected}
                                                                            key={name}
                                                                            className={`ps-custom-select-item ${isSelected ? "ps-custom-select-item-selected" : ""}`}
                                                                            onClick={() => {
                                                                                handleUpdateDnsSettings({ secondaryProviderName: name });
                                                                                setIsSecondaryDnsOpen(false);
                                                                            }}
                                                                        >
                                                                            <span className="ps-custom-select-value">{name}</span>
                                                                            <span className="ps-select-item-meta">
                                                                                {latency && (
                                                                                    <span className={`ps-latency-pill ps-latency-${latency.tone}`}>
                                                                                        {latency.text}
                                                                                    </span>
                                                                                )}
                                                                                {isSelected && (
                                                                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                                                                        <polyline points="20 6 9 17 4 12" />
                                                                                    </svg>
                                                                                )}
                                                                            </span>
                                                                        </button>
                                                                    );
                                                                })}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="ps-dns-pills-grid">
                                                    <div className="ps-dns-setting-block">
                                                        <span className="ps-label">Query timeout</span>
                                                        <div className="ps-pill-group" role="group" aria-label="DNS query timeout">
                                                            {DNS_TIMEOUT_OPTIONS.map(ms => (
                                                                <button
                                                                    key={ms}
                                                                    type="button"
                                                                    aria-pressed={dnsSettings.timeoutMs === ms}
                                                                    className={`ps-pill-btn${dnsSettings.timeoutMs === ms ? " ps-pill-btn-active" : ""}`}
                                                                    onClick={() => handleUpdateDnsSettings({ timeoutMs: ms })}
                                                                >
                                                                    {formatTimeoutLabel(ms)}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    </div>

                                                    <div className="ps-dns-setting-block">
                                                        <span className="ps-label">Diagnostic cache TTL</span>
                                                        <div className="ps-pill-group" role="group" aria-label="DNS diagnostic cache TTL">
                                                            {DNS_TTL_OPTIONS.map(min => (
                                                                <button
                                                                    key={min}
                                                                    type="button"
                                                                    aria-pressed={dnsSettings.ttlMinutes === min}
                                                                    className={`ps-pill-btn${dnsSettings.ttlMinutes === min ? " ps-pill-btn-active" : ""}`}
                                                                    onClick={() => handleUpdateDnsSettings({ ttlMinutes: min })}
                                                                >
                                                                    {min}m
                                                                </button>
                                                            ))}
                                                        </div>
                                                    </div>
                                                </div>

                                                <button
                                                    type="button"
                                                    role="switch"
                                                    aria-checked={dnsSettings.showNotifications}
                                                    aria-label="Toggle DNS status notifications"
                                                    className="ps-toggle-row ps-toggle-row-compact"
                                                    onClick={() => handleUpdateDnsSettings({ showNotifications: !dnsSettings.showNotifications })}
                                                >
                                                    <span className="ps-toggle-info">
                                                        <span className="ps-toggle-title">Status notifications</span>
                                                        <span className="ps-toggle-desc">Show toast notifications when encrypted DNS changes or fails verification.</span>
                                                    </span>
                                                    <span className={`ps-toggle-switch${dnsSettings.showNotifications ? " ps-toggle-switch-on" : ""}`} aria-hidden="true">
                                                        <span className="ps-toggle-knob" />
                                                    </span>
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>
                        </Card>
                    </div>
                </div>

                <Card className="ps-card ps-shields-card">
                    <div className="ps-card-header">
                        <div className="ps-header-title-group">
                            <h2 className="ps-card-title-text">Protection Shields</h2>
                            <span className={`ps-badge ${coreShieldsOffCount === 0 ? "ps-badge-green" : "ps-badge-amber"}`}>
                                {coreShieldsOffCount === 0 ? "Core active" : `${coreShieldsOffCount} off`}
                            </span>
                        </div>
                        <span className="ps-header-meta">
                            {activeCoreShieldCount}/{CORE_SHIELD_KEYS.length} core · {activeExperimentCount}/{EXPERIMENTS.length} experimental
                            {hostRuleEntries.length > 0 ? ` · ${hostRuleEntries.length} ${hostRuleEntries.length === 1 ? "host rule" : "host rules"}` : ""}
                        </span>
                    </div>

                    <div className="ps-shields-grid">
                        {coreSurfaceTags.map(({ key, title, shortDesc, description }) => {
                            const active = shields[key];
                            return (
                                <button
                                    key={key}
                                    type="button"
                                    role="switch"
                                    aria-checked={active}
                                    title={description}
                                    className={`ps-shield-tile${active ? " ps-shield-tile-active" : ""}`}
                                    onClick={() => toggleShield(key)}
                                >
                                    <div className="ps-shield-tile-head">
                                        <span className="ps-shield-tile-title">{title}</span>
                                        <span className={`ps-mini-switch${active ? " ps-mini-switch-on" : ""}`} aria-hidden="true">
                                            <span className="ps-mini-switch-knob" />
                                        </span>
                                    </div>
                                    <span className="ps-shield-tile-desc">{shortDesc}</span>
                                </button>
                            );
                        })}
                    </div>

                    <div className="ps-disclosures-grid">
                        <div className="ps-disclosure">
                            <button
                                type="button"
                                className="ps-disclosure-trigger"
                                aria-expanded={experimentsExpanded}
                                onClick={() => setExperimentsExpanded(prev => !prev)}
                            >
                                <span className="ps-disclosure-title">
                                    Experimental shields
                                    <span className={`ps-badge ps-badge-xs ${activeExperimentCount > 0 ? "ps-badge-blue" : "ps-badge-muted"}`}>
                                        {activeExperimentCount}/{EXPERIMENTS.length} active
                                    </span>
                                </span>
                                <svg
                                    className={`ps-custom-select-chevron ${experimentsExpanded ? "ps-chevron-rotated" : ""}`}
                                    width="14"
                                    height="14"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                >
                                    <polyline points="6 9 12 15 18 9" />
                                </svg>
                            </button>

                            {experimentsExpanded && (
                                <div className="ps-disclosure-body">
                                    {EXPERIMENTS.map(experiment => (
                                        <button
                                            type="button"
                                            role="switch"
                                            aria-checked={shields[experiment.key]}
                                            aria-label={`Toggle ${experiment.title}`}
                                            className="ps-toggle-row ps-toggle-row-compact"
                                            key={experiment.key}
                                            onClick={() => toggleShield(experiment.key)}
                                        >
                                            <span className="ps-toggle-info">
                                                <span className="ps-toggle-title">{experiment.title}</span>
                                                <span className="ps-toggle-desc">{experiment.description}</span>
                                            </span>
                                            <span className={`ps-toggle-switch${shields[experiment.key] ? " ps-toggle-switch-on" : ""}`} aria-hidden="true">
                                                <span className="ps-toggle-knob" />
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div className="ps-disclosure">
                            <button
                                type="button"
                                className="ps-disclosure-trigger"
                                aria-expanded={hostRulesExpanded}
                                onClick={() => setHostRulesExpanded(prev => !prev)}
                            >
                                <span className="ps-disclosure-title">
                                    Host rules
                                    <span className={`ps-badge ps-badge-xs ${hostRuleEntries.length > 0 ? "ps-badge-amber" : "ps-badge-muted"}`}>
                                        {hostRuleEntries.length} {hostRuleEntries.length === 1 ? "rule" : "rules"}
                                    </span>
                                </span>
                                <svg
                                    className={`ps-custom-select-chevron ${hostRulesExpanded ? "ps-chevron-rotated" : ""}`}
                                    width="14"
                                    height="14"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                >
                                    <polyline points="6 9 12 15 18 9" />
                                </svg>
                            </button>

                            {hostRulesExpanded && (
                                <div className="ps-disclosure-body">
                                    {hostRuleEntries.length > 0 ? (
                                        hostRuleEntries.map(([host, rule]) => (
                                            <div className="ps-host-rule-row" key={host}>
                                                <div className="ps-host-rule-info">
                                                    <span className="ps-host-rule-domain ps-mono" title={host}>{host}</span>
                                                    <span className={`ps-rule-tag ps-rule-${rule}`}>
                                                        {rule === "allow" ? "Token forwarding allowed" : "Always blocked"}
                                                    </span>
                                                </div>
                                                <button
                                                    type="button"
                                                    className="ps-btn ps-btn-compact ps-btn-subtle"
                                                    onClick={() => clearHostRule(host)}
                                                >
                                                    Clear
                                                </button>
                                            </div>
                                        ))
                                    ) : (
                                        <div className="ps-host-rule-empty">
                                            No per-host overrides configured. Select any third-party guard event to allow token forwarding or always block its host.
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </Card>

                <Card className="ps-card">
                    <div className="ps-card-header">
                        <div className="ps-header-title-group">
                            <h2 className="ps-card-title-text">Outbound Surfaces</h2>
                        </div>
                        <div className="ps-routes-summary">
                            <div className="ps-summary-metric">
                                <span className="ps-summary-num">{totalMappedRoutes}</span>
                                <span className="ps-summary-lbl">Mapped</span>
                            </div>
                            <span className="ps-summary-sep" aria-hidden="true" />
                            <div className="ps-summary-metric">
                                <span className="ps-summary-num">{totalBlockedRoutes}</span>
                                <span className="ps-summary-lbl">Blocked</span>
                            </div>
                            <button
                                type="button"
                                className="ps-summary-badge ps-summary-badge-interactive"
                                onClick={() => openAllowedRequestsModal("all")}
                                title="Inspect all allowed outbound requests"
                            >
                                <span className="ps-summary-num">{allowedLogs.length}</span>
                                <span className="ps-summary-lbl">Allowed</span>
                                <svg
                                    className="ps-summary-badge-icon"
                                    width="11"
                                    height="11"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2.2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    aria-hidden="true"
                                >
                                    <polyline points="9 18 15 12 9 6" />
                                </svg>
                            </button>
                        </div>
                    </div>
                    <div className="ps-card-subtitle">
                        Known outbound route groups and their live state. Select "Allowed" or any route card to inspect sent requests.
                    </div>

                    <div className="ps-outbound-grid">
                        {outboundRoutes.map(route => (
                            <div
                                key={route.id}
                                className="ps-route-card ps-route-card-interactive"
                                role="button"
                                tabIndex={0}
                                onClick={() => openAllowedRequestsModal(route.title)}
                                onKeyDown={e => {
                                    if (e.key === "Enter" || e.key === " ") {
                                        e.preventDefault();
                                        openAllowedRequestsModal(route.title);
                                    }
                                }}
                                title={`Inspect allowed requests for ${route.title}`}
                            >
                                <div className="ps-route-header">
                                    <span className="ps-route-title">{route.title}</span>
                                    <span className={`ps-badge ps-badge-sm ${route.statusType === "demand" || route.statusType === "plugin" ? "ps-badge-blue" : "ps-badge-green"}`}>
                                        {route.status}
                                    </span>
                                </div>
                                <div className="ps-route-endpoints">{route.endpoints.join(" / ")}</div>
                                <div className="ps-route-desc">{route.description}</div>
                                <div className="ps-route-stats">
                                    <span className="ps-route-stat">{route.count} observed</span>
                                    {route.blockedCount > 0 && (
                                        <span className="ps-route-stat ps-route-stat-blocked">{route.blockedCount} blocked</span>
                                    )}
                                    <span className="ps-route-inspect" aria-hidden="true">Inspect →</span>
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className="ps-footer-note">
                        Observed counters cover this runtime session. This inventory does not make test requests and optional plugins can add destinations when you enable or use them.
                    </div>
                </Card>
            </div>
        </SettingsTab>
    );
}

export default PrivacySecurityPanel;
