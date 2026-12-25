/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { app, net } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { connect as tlsConnect } from "tls";

import { SETTINGS_DIR } from "../utils/constants";
import { buildDnsQuery, parseDnsAnswer, queryDoH as queryDoHOverFetch } from "./dohWire";

const PRIVACY_SETTINGS_FILE = join(SETTINGS_DIR, "privacy.json");

const VERIFY_HOSTNAME = "discord.com";
const DEFAULT_TIMEOUT_MS = 3000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 15000;
const DEFAULT_TTL_MINUTES = 15;
const MIN_TTL_MINUTES = 1;
const MAX_TTL_MINUTES = 60;
const MAX_CUSTOM_NAME_LENGTH = 64;
const DOT_HOST_REGEX = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/i;

export interface DnsProviderConfig {
    doh: string;
    fallback: string;
    dot?: string;
    custom?: boolean;
}

export interface DnsSettingsSnapshot {
    strictMode: boolean;
    secondaryProviderName: string | null;
    timeoutMs: number;
    ttlMinutes: number;
    showNotifications: boolean;
}

export interface CustomEndpointResult {
    ok: boolean;
    applied?: boolean;
    error?: string;
}

export function validateCustomEndpoint(
    rawName: string,
    rawDoh: string,
    rawDot?: string
): { ok: true; name: string; doh: string; dot?: string; } | { ok: false; error: string; } {
    const name = typeof rawName === "string" ? rawName.trim() : "";
    const doh = typeof rawDoh === "string" ? rawDoh.trim() : "";
    const dot = typeof rawDot === "string" ? rawDot.trim() : "";

    if (!name) {
        return { ok: false, error: "Enter a name for the custom DNS provider." };
    }
    if (name.length > MAX_CUSTOM_NAME_LENGTH) {
        return { ok: false, error: `Provider name must be ${MAX_CUSTOM_NAME_LENGTH} characters or fewer.` };
    }
    if (Object.hasOwn(DNS_PROVIDERS, name)) {
        return { ok: false, error: "A built-in DNS provider already uses that name." };
    }
    if (!doh) {
        return { ok: false, error: "Enter an encrypted HTTPS DoH endpoint URL." };
    }

    let parsed: URL;
    try {
        parsed = new URL(doh);
    } catch {
        return { ok: false, error: "Enter a valid HTTPS DoH URL." };
    }

    if (parsed.protocol !== "https:") {
        return { ok: false, error: "DoH endpoint must use https:// for encrypted DNS." };
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
        return { ok: false, error: "Enter a valid HTTPS DoH URL without embedded credentials." };
    }

    if (dot && !DOT_HOST_REGEX.test(dot)) {
        return { ok: false, error: "Enter a valid DoT hostname such as dns.example.com." };
    }

    return {
        ok: true,
        name,
        doh: parsed.toString(),
        dot: dot || undefined
    };
}

export const DNS_PROVIDERS: Record<string, DnsProviderConfig> = {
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
};

export interface DnsCacheEntry {
    hostname: string;
    ip: string;
    expiresAt: number;
}

export interface DnsDiagnosticLog {
    timestamp: number;
    level: "info" | "success" | "warn" | "error";
    message: string;
}

class DnsResolverEngine {
    private selectedProviderName: string = "Cloudflare 1.1.1.1";
    private secondaryProviderName: string | null = null;
    private customEndpoints: Record<string, DnsProviderConfig> = {};
    private latencies: Record<string, number> = {};
    private cache = new Map<string, DnsCacheEntry>();
    private cacheMaxCapacity = 256;
    private ttlMinutes = DEFAULT_TTL_MINUTES;
    private timeoutMs = DEFAULT_TIMEOUT_MS;
    private strictMode = false;
    private showNotifications = true;
    private cacheHits = 0;
    private cacheMisses = 0;
    private diagnosticLogs: DnsDiagnosticLog[] = [];
    private isDiagnosticRunning = false;
    private abortDiagnosticController: AbortController | null = null;
    private isInitialized = false;
    private settingsLoaded = false;
    private dnsEnabled = true;
    private appliedDns = false;
    private appliedResolverSignature: string | null = null;
    private applyGeneration = 0;
    private lastApplyError: string | null = null;

    constructor() {
        this.loadSettings();
        this.addLog("info", `Encrypted DNS Resolver initialized. Opt-in: ${this.dnsEnabled ? "enabled" : "disabled"} (provider: ${this.selectedProviderName}, mode: ${this.getSecureDnsMode()}).`);
    }

    private getSecureDnsMode(): "secure" | "automatic" {
        return this.strictMode ? "secure" : "automatic";
    }

    private getConfiguredEndpoints(): { primary: DnsProviderConfig; secondary: DnsProviderConfig | null; servers: string[]; } {
        const providers = this.getAllProviders();
        const primary = providers[this.selectedProviderName] || DNS_PROVIDERS["Cloudflare 1.1.1.1"];
        const secondary = this.secondaryProviderName && this.secondaryProviderName !== this.selectedProviderName
            ? (providers[this.secondaryProviderName] ?? null)
            : null;
        const servers = secondary && secondary.doh !== primary.doh
            ? [primary.doh, secondary.doh]
            : [primary.doh];
        return { primary, secondary, servers };
    }

    private buildResolverSignature(mode: "secure" | "automatic", servers: string[]): string {
        return `${mode}|${servers.join(",")}`;
    }

    public init() {
        if (this.isInitialized) return;
        this.isInitialized = true;
        if (!this.settingsLoaded) this.loadSettings();

        if (app.isReady()) {
            this.applyStartupConfig();
        } else {
            app.whenReady().then(() => this.applyStartupConfig());
        }
    }

    private applyStartupConfig(): void {
        if (!this.dnsEnabled) {
            this.appliedDns = false;
            this.lastApplyError = null;
            return;
        }

        if (typeof app.configureHostResolver !== "function") {
            this.appliedDns = false;
            this.lastApplyError = "This Electron build does not support app.configureHostResolver.";
            this.addLog("warn", this.lastApplyError);
            return;
        }

        const { primary, secondary, servers } = this.getConfiguredEndpoints();
        const mode = this.getSecureDnsMode();
        const signature = this.buildResolverSignature(mode, servers);
        const generation = ++this.applyGeneration;

        // Apply DoH synchronously during app.whenReady() before Discord opens
        // its window and starts loading guild icons from cdn.discordapp.com. Waiting on an
        // async probe first causes configureHostResolver() to fire mid-load and reset active
        // HTTP/2 & QUIC streams with net::ERR_CONNECTION_CLOSED.
        if (this.appliedResolverSignature !== signature) {
            try {
                app.configureHostResolver({
                    enableBuiltInResolver: true,
                    secureDnsMode: mode,
                    secureDnsServers: servers
                });
                this.appliedResolverSignature = signature;
                this.appliedDns = true;
                this.lastApplyError = null;
                this.addLog("info", `Applied Encrypted DNS (DoH) to Electron session in ${mode.toUpperCase()} mode: ${servers.join(", ")}`);
            } catch (e: unknown) {
                const message = e instanceof Error ? e.message : String(e);
                this.appliedDns = false;
                this.lastApplyError = `Failed to apply encrypted DNS: ${message}`;
                this.addLog("error", `Failed to apply DNS configuration to Electron session: ${message}`);
                console.error("[Privacy] Failed to apply DNS configuration to Electron session", e);
                return;
            }
        }

        void this.verifyStartupProvider(primary, secondary, generation);
    }

    private async verifyStartupProvider(primary: DnsProviderConfig, secondary: DnsProviderConfig | null, generation: number): Promise<void> {
        const verificationError = await this.verifyProvider(primary);
        if (generation !== this.applyGeneration || !this.dnsEnabled) return;

        if (verificationError) {
            if (secondary && secondary.doh !== primary.doh) {
                const secondaryError = await this.verifyProvider(secondary);
                if (generation !== this.applyGeneration || !this.dnsEnabled) return;
                if (!secondaryError) {
                    this.appliedDns = true;
                    this.lastApplyError = null;
                    this.addLog("warn", `${verificationError} Backup encrypted DNS (${secondary.doh}) verified and active.`);
                    return;
                }
            }
            this.appliedDns = false;
            this.lastApplyError = verificationError;
            this.addLog("error", `${verificationError} Keeping the system resolver.`);
            console.error("[Privacy] Encrypted DNS was not verified, reverting to system resolver:", verificationError);
            this.disableElectronSession();
        }
    }

    private async verifyProvider(config: DnsProviderConfig): Promise<string | null> {
        const { timeoutMs } = this;
        const settle = <T>(promise: Promise<T>): Promise<T> => new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`Verification timed out after ${timeoutMs}ms.`)), timeoutMs + 1000);
            promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
        });

        try {
            const address = await settle(this.queryDoH(config.doh, VERIFY_HOSTNAME, timeoutMs));
            if (address) return null;
            return `The encrypted DNS provider (${config.doh}) did not return an address for ${VERIFY_HOSTNAME}.`;
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            return `Could not reach the encrypted DNS provider (${config.doh}): ${msg}`;
        }
    }

    public async applyToElectronSession(): Promise<boolean> {
        const generation = ++this.applyGeneration;

        if (!this.dnsEnabled) {
            this.appliedDns = false;
            this.lastApplyError = null;
            return false;
        }

        if (typeof app.configureHostResolver !== "function") {
            this.appliedDns = false;
            this.lastApplyError = "This Electron build does not support app.configureHostResolver.";
            this.addLog("warn", this.lastApplyError);
            return false;
        }

        const { primary, servers } = this.getConfiguredEndpoints();
        const mode = this.getSecureDnsMode();
        const signature = this.buildResolverSignature(mode, servers);

        const verificationError = await this.verifyProvider(primary);
        if (generation !== this.applyGeneration || !this.dnsEnabled) return false;

        if (verificationError) {
            this.appliedDns = false;
            this.lastApplyError = verificationError;
            this.addLog("error", `${verificationError} Keeping the system resolver.`);
            console.error("[Privacy] Encrypted DNS was not applied:", verificationError);
            this.disableElectronSession();
            return false;
        }

        if (this.appliedResolverSignature === signature) {
            this.lastApplyError = null;
            this.appliedDns = true;
            return true;
        }

        try {
            app.configureHostResolver({
                enableBuiltInResolver: true,
                secureDnsMode: mode,
                secureDnsServers: servers
            });
            this.appliedResolverSignature = signature;
            this.lastApplyError = null;
            this.appliedDns = true;
            this.addLog("info", `Applied Encrypted DNS (DoH) to Electron session in ${mode.toUpperCase()} mode: ${servers.join(", ")}`);
            return true;
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            this.appliedDns = false;
            this.lastApplyError = `Failed to apply encrypted DNS: ${message}`;
            this.addLog("error", `Failed to apply DNS configuration to Electron session: ${message}`);
            console.error("[Privacy] Failed to apply DNS configuration to Electron session", e);
            return false;
        }
    }

    private loadSettings() {
        this.settingsLoaded = true;
        try {
            if (existsSync(PRIVACY_SETTINGS_FILE)) {
                const data = JSON.parse(readFileSync(PRIVACY_SETTINGS_FILE, "utf-8"));
                if (typeof data.selectedProviderName === "string" && data.selectedProviderName) {
                    this.selectedProviderName = data.selectedProviderName;
                }
                if (data.customEndpoints && typeof data.customEndpoints === "object") {
                    const sanitized: Record<string, DnsProviderConfig> = {};
                    for (const [key, val] of Object.entries(data.customEndpoints as Record<string, Partial<DnsProviderConfig>>)) {
                        if (!val || typeof val.doh !== "string") continue;
                        const checked = validateCustomEndpoint(key, val.doh, typeof val.dot === "string" ? val.dot : undefined);
                        if (checked.ok) {
                            sanitized[checked.name] = {
                                doh: checked.doh,
                                fallback: typeof val.fallback === "string" ? val.fallback.trim() : "",
                                dot: checked.dot,
                                custom: true
                            };
                        }
                    }
                    this.customEndpoints = sanitized;
                }
                if (typeof data.dnsEnabled === "boolean") {
                    this.dnsEnabled = data.dnsEnabled;
                }
                if (typeof data.strictMode === "boolean") {
                    this.strictMode = data.strictMode;
                }
                if (typeof data.timeoutMs === "number" && Number.isFinite(data.timeoutMs)) {
                    this.timeoutMs = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(data.timeoutMs)));
                }
                if (typeof data.ttlMinutes === "number" && Number.isFinite(data.ttlMinutes)) {
                    this.ttlMinutes = Math.max(MIN_TTL_MINUTES, Math.min(MAX_TTL_MINUTES, Math.round(data.ttlMinutes)));
                }
                if (typeof data.showNotifications === "boolean") {
                    this.showNotifications = data.showNotifications;
                }
                if (typeof data.secondaryProviderName === "string" && data.secondaryProviderName) {
                    this.secondaryProviderName = data.secondaryProviderName;
                } else {
                    this.secondaryProviderName = null;
                }
                const allProviders = this.getAllProviders();
                if (!allProviders[this.selectedProviderName]) {
                    this.selectedProviderName = "Cloudflare 1.1.1.1";
                }
                if (this.secondaryProviderName && (!allProviders[this.secondaryProviderName] || this.secondaryProviderName === this.selectedProviderName)) {
                    this.secondaryProviderName = null;
                }
            }
        } catch (e) {
            console.error("[Privacy] Failed to load DNS settings", e);
        }
    }

    private saveSettings() {
        try {
            mkdirSync(SETTINGS_DIR, { recursive: true });
            let existingData: Record<string, unknown> = {};
            if (existsSync(PRIVACY_SETTINGS_FILE)) {
                try {
                    existingData = JSON.parse(readFileSync(PRIVACY_SETTINGS_FILE, "utf-8"));
                } catch { }
            }
            const data = {
                ...existingData,
                selectedProviderName: this.selectedProviderName,
                secondaryProviderName: this.secondaryProviderName,
                customEndpoints: this.customEndpoints,
                dnsEnabled: this.dnsEnabled,
                strictMode: this.strictMode,
                timeoutMs: this.timeoutMs,
                ttlMinutes: this.ttlMinutes,
                showNotifications: this.showNotifications
            };
            writeFileSync(PRIVACY_SETTINGS_FILE, JSON.stringify(data, null, 4));
        } catch (e) {
            console.error("[Privacy] Failed to save DNS settings", e);
        }
    }

    public getSettings(): DnsSettingsSnapshot {
        return {
            strictMode: this.strictMode,
            secondaryProviderName: this.secondaryProviderName,
            timeoutMs: this.timeoutMs,
            ttlMinutes: this.ttlMinutes,
            showNotifications: this.showNotifications
        };
    }

    public async updateSettings(patch: Partial<DnsSettingsSnapshot>): Promise<DnsSettingsSnapshot & { applied: boolean; }> {
        let shouldReapply = false;

        if (typeof patch.strictMode === "boolean" && patch.strictMode !== this.strictMode) {
            this.strictMode = patch.strictMode;
            shouldReapply = true;
            this.addLog("info", `Encrypted DNS mode set to ${this.strictMode ? "STRICT (DoH only)" : "AUTOMATIC (OS DNS fallback)"}.`);
        }

        if (patch.secondaryProviderName !== undefined) {
            const candidate = typeof patch.secondaryProviderName === "string" && patch.secondaryProviderName.trim()
                ? patch.secondaryProviderName.trim()
                : null;
            const allProviders = this.getAllProviders();
            const validSecondary = candidate && candidate !== this.selectedProviderName && allProviders[candidate]
                ? candidate
                : null;
            if (validSecondary !== this.secondaryProviderName) {
                this.secondaryProviderName = validSecondary;
                shouldReapply = true;
                this.addLog("info", validSecondary
                    ? `Backup encrypted DNS provider set to ${validSecondary}.`
                    : "Backup encrypted DNS provider cleared.");
            }
        }

        if (typeof patch.timeoutMs === "number" && Number.isFinite(patch.timeoutMs)) {
            const clamped = Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.round(patch.timeoutMs)));
            if (clamped !== this.timeoutMs) {
                this.timeoutMs = clamped;
                this.addLog("info", `DNS query timeout set to ${clamped}ms.`);
            }
        }

        if (typeof patch.ttlMinutes === "number" && Number.isFinite(patch.ttlMinutes)) {
            const clamped = Math.max(MIN_TTL_MINUTES, Math.min(MAX_TTL_MINUTES, Math.round(patch.ttlMinutes)));
            if (clamped !== this.ttlMinutes) {
                this.ttlMinutes = clamped;
                this.addLog("info", `DNS diagnostic cache TTL set to ${clamped} minutes.`);
            }
        }

        if (typeof patch.showNotifications === "boolean" && patch.showNotifications !== this.showNotifications) {
            this.showNotifications = patch.showNotifications;
        }

        this.saveSettings();

        if (shouldReapply && this.dnsEnabled) {
            await this.applyToElectronSession();
        }

        return {
            ...this.getSettings(),
            applied: this.appliedDns
        };
    }

    public isEnabled(): boolean {
        return this.dnsEnabled;
    }

    /** Whether encrypted DNS is actually in effect (verified + applied). */
    public isApplied(): boolean {
        return this.appliedDns;
    }

    /** Why encrypted DNS could not be applied, if it could not. */
    public getLastError(): string | null {
        return this.lastApplyError;
    }

    public async setEnabled(enabled: boolean): Promise<boolean> {
        if (!enabled) {
            this.applyGeneration++;
            this.dnsEnabled = false;
            this.appliedDns = false;
            this.lastApplyError = null;
            this.saveSettings();
            this.disableElectronSession();
            this.addLog("info", "Encrypted DNS disabled by the user; the app is using the system resolver.");
            return false;
        }

        this.dnsEnabled = true;
        const applied = await this.applyToElectronSession();
        if (!applied) {
            this.dnsEnabled = false;
            this.addLog("error", "Encrypted DNS was left disabled because the selected provider could not be verified.");
        }
        this.saveSettings();
        return applied;
    }

    private disableElectronSession() {
        if (this.appliedResolverSignature === null) return;
        this.appliedResolverSignature = null;
        try {
            if (typeof app.configureHostResolver === "function") {
                app.configureHostResolver({ enableBuiltInResolver: true });
                this.addLog("info", "Encrypted DNS disabled; the app is using the system resolver.");
            } else {
                this.addLog("warn", "app.configureHostResolver is not supported in this Electron environment.");
            }
        } catch (e: unknown) {
            const msg = e instanceof Error ? e.message : String(e);
            console.error("[Privacy] Failed to disable DNS configuration on Electron session", e);
            this.addLog("error", `Failed to disable DNS configuration on Electron session: ${msg}`);
        }
    }

    public getAllProviders(): Record<string, DnsProviderConfig> {
        const customMarked: Record<string, DnsProviderConfig> = {};
        for (const [name, config] of Object.entries(this.customEndpoints)) {
            customMarked[name] = { ...config, custom: true };
        }
        return { ...DNS_PROVIDERS, ...customMarked };
    }

    public getSelectedProviderName(): string {
        return this.selectedProviderName;
    }

    public async setSelectedProvider(name: string): Promise<boolean> {
        if (typeof name !== "string") return false;
        const providers = this.getAllProviders();
        if (!providers[name]) return false;

        this.selectedProviderName = name;
        if (this.secondaryProviderName === name) {
            this.secondaryProviderName = null;
        }
        this.saveSettings();
        this.addLog("info", `DNS Provider switched to: ${name}`);
        return this.dnsEnabled ? await this.applyToElectronSession() : false;
    }

    public async addCustomEndpoint(name: string, doh: string, dot?: string): Promise<CustomEndpointResult> {
        const checked = validateCustomEndpoint(name, doh, dot);
        if (!checked.ok) {
            return { ok: false, error: checked.error };
        }

        this.customEndpoints[checked.name] = {
            doh: checked.doh,
            fallback: "",
            dot: checked.dot,
            custom: true
        };
        this.selectedProviderName = checked.name;
        if (this.secondaryProviderName === checked.name) {
            this.secondaryProviderName = null;
        }
        this.saveSettings();
        this.addLog("success", `Custom encrypted DNS endpoint added and selected: ${checked.name} (${checked.doh})`);
        const applied = this.dnsEnabled ? await this.applyToElectronSession() : false;
        return {
            ok: true,
            applied,
            error: this.dnsEnabled && !applied ? (this.lastApplyError ?? undefined) : undefined
        };
    }

    public async removeCustomEndpoint(name: string): Promise<boolean> {
        if (typeof name !== "string" || !Object.hasOwn(this.customEndpoints, name)) {
            return false;
        }

        delete this.customEndpoints[name];
        delete this.latencies[name];

        let shouldReapply = false;
        if (this.selectedProviderName === name) {
            this.selectedProviderName = "Cloudflare 1.1.1.1";
            shouldReapply = true;
        }
        if (this.secondaryProviderName === name) {
            this.secondaryProviderName = null;
            shouldReapply = true;
        }

        this.saveSettings();
        this.addLog("info", `Custom DNS endpoint removed: ${name}`);

        if (shouldReapply && this.dnsEnabled) {
            await this.applyToElectronSession();
        }
        return true;
    }

    public getLatencies(): Record<string, number> {
        return { ...this.latencies };
    }

    public async pingAllLatencies(): Promise<Record<string, number>> {
        const providers = this.getAllProviders();
        const entries = Object.entries(providers);

        await Promise.all(
            entries.map(async ([name, config]) => {
                const rtt = await this.pingEndpoint(config.doh);
                if (rtt >= 0) {
                    this.latencies[name] = rtt;
                } else {
                    this.latencies[name] = -1;
                }
            })
        );

        return this.getLatencies();
    }

    private async pingEndpoint(dohUrl: string): Promise<number> {
        const start = Date.now();
        try {
            await this.queryDoH(dohUrl, VERIFY_HOSTNAME, this.timeoutMs);
            return Date.now() - start;
        } catch {
            return -1;
        }
    }

    public async resolveHostname(hostname: string): Promise<string | null> {
        const now = Date.now();
        const cached = this.cache.get(hostname);
        if (cached && cached.expiresAt > now) {
            this.cacheHits++;
            this.cache.delete(hostname);
            this.cache.set(hostname, cached);
            return cached.ip;
        }

        this.cacheMisses++;

        const { primary, secondary } = this.getConfiguredEndpoints();

        let resolvedIp: string | null = null;
        try {
            resolvedIp = await this.queryDoH(primary.doh, hostname, this.timeoutMs);
        } catch {
            this.addLog("warn", secondary
                ? `Primary DNS timeout/error for ${hostname}. Triggering backup encrypted failover (${this.secondaryProviderName})...`
                : `Primary DNS timeout/error for ${hostname}.`);
        }

        if (!resolvedIp && secondary && primary.doh !== secondary.doh) {
            try {
                resolvedIp = await this.queryDoH(secondary.doh, hostname, this.timeoutMs);
                if (resolvedIp) {
                    this.addLog("info", `Backup encrypted DNS failover succeeded for ${hostname}: ${resolvedIp}`);
                }
            } catch {
                this.addLog("warn", `Backup encrypted DNS query failed for ${hostname}.`);
            }
        }

        if (!resolvedIp) {
            this.addLog("warn", `Could not resolve ${hostname} over encrypted DNS; leaving it unresolved.`);
            return null;
        }

        this.addToCache(hostname, resolvedIp);
        return resolvedIp;
    }

    private async queryDoH(dohUrl: string, hostname: string, timeoutMs: number): Promise<string | null> {
        return await queryDoHOverFetch(
            (url, init) => net.fetch(url, init as any) as unknown as Promise<Response>,
            dohUrl,
            hostname,
            timeoutMs
        );
    }

    private queryDoT(dotHost: string, serverIp: string, hostname: string, timeoutMs: number): Promise<string | null> {
        return new Promise((resolve, reject) => {
            const query = buildDnsQuery(hostname);
            const framed = Buffer.alloc(2 + query.length);
            framed.writeUInt16BE(query.length, 0);
            query.copy(framed, 2);

            const socket = tlsConnect({
                host: serverIp,
                port: 853,
                servername: dotHost,
                minVersion: "TLSv1.2"
            });

            let settled = false;
            let responseBuf = Buffer.alloc(0);
            let expectedLen = -1;

            const cleanup = () => {
                clearTimeout(timer);
                socket.removeAllListeners();
                socket.destroy();
            };
            const finish = (ip: string | null) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(ip);
            };
            const fail = (err: Error) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
            };

            const timer = setTimeout(() => fail(new Error(`DoT timeout after ${timeoutMs}ms`)), timeoutMs);

            socket.on("secureConnect", () => {
                if (!socket.authorized) {
                    fail(new Error(`DoT TLS cert not authorized: ${socket.authorizationError}`));
                    return;
                }
                socket.write(framed);
            });

            socket.on("data", (chunk: Buffer) => {
                responseBuf = Buffer.concat([responseBuf, chunk]);
                if (expectedLen < 0 && responseBuf.length >= 2) {
                    expectedLen = responseBuf.readUInt16BE(0);
                }
                if (expectedLen >= 0 && responseBuf.length >= expectedLen + 2) {
                    const dnsMsg = responseBuf.subarray(2, 2 + expectedLen);
                    finish(parseDnsAnswer(dnsMsg));
                }
            });

            socket.on("error", err => fail(err instanceof Error ? err : new Error(String(err))));
            socket.on("end", () => {
                if (!settled) fail(new Error("DoT connection closed before a full response"));
            });
        });
    }

    private addToCache(hostname: string, ip: string) {
        if (this.cache.size >= this.cacheMaxCapacity) {
            const oldestKey = this.cache.keys().next().value;
            if (oldestKey) this.cache.delete(oldestKey);
        }
        const expiresAt = Date.now() + this.ttlMinutes * 60 * 1000;
        this.cache.set(hostname, { hostname, ip, expiresAt });
    }

    public getCacheStats() {
        return {
            size: this.cache.size,
            maxCapacity: this.cacheMaxCapacity,
            ttlMinutes: this.ttlMinutes,
            hits: this.cacheHits,
            misses: this.cacheMisses
        };
    }

    public setTtlMinutes(minutes: number) {
        if (minutes >= MIN_TTL_MINUTES && minutes <= MAX_TTL_MINUTES) {
            this.ttlMinutes = Math.round(minutes);
            this.saveSettings();
            this.addLog("info", `DNS diagnostic cache TTL set to ${this.ttlMinutes} minutes.`);
        }
    }

    public clearCache() {
        this.cache.clear();
        this.cacheHits = 0;
        this.cacheMisses = 0;
        this.addLog("success", "DNS LRU Cache cleared successfully");
    }

    public getDiagnosticLogs(): DnsDiagnosticLog[] {
        return [...this.diagnosticLogs];
    }

    public addLog(level: "info" | "success" | "warn" | "error", message: string) {
        this.diagnosticLogs.push({
            timestamp: Date.now(),
            level,
            message
        });
        if (this.diagnosticLogs.length > 100) {
            this.diagnosticLogs.shift();
        }
    }

    public stopDiagnostic() {
        if (this.abortDiagnosticController) {
            this.abortDiagnosticController.abort();
            this.abortDiagnosticController = null;
        }
        this.isDiagnosticRunning = false;
        this.addLog("info", "Diagnostic execution stopped by user.");
    }

    public async runDiagnostic(mode: "doh" | "dot" | "auto") {
        if (this.isDiagnosticRunning) {
            this.stopDiagnostic();
        }

        this.isDiagnosticRunning = true;
        this.abortDiagnosticController = new AbortController();
        const { signal } = this.abortDiagnosticController;

        this.addLog("info", `Starting Diagnostic Test [Mode: ${mode.toUpperCase()}]...`);

        const { primary: provider, secondary } = this.getConfiguredEndpoints();
        const { timeoutMs } = this;

        try {
            if (mode === "doh" || mode === "auto") {
                if (signal.aborted) return;
                this.addLog("info", `Testing DoH endpoint: ${provider.doh}`);
                const latency = await this.pingEndpoint(provider.doh);
                if (signal.aborted) return;

                if (latency >= 0) {
                    this.addLog("success", `DoH endpoint reachable in ${latency}ms`);
                    this.addLog("info", "Resolving test target \"discord.com\" over DoH...");
                    const dohIp = await this.queryDoH(provider.doh, "discord.com", timeoutMs).catch(() => null);
                    if (signal.aborted) return;
                    if (dohIp) {
                        this.addLog("success", `DoH resolution complete. "discord.com" -> ${dohIp}`);
                    } else {
                        this.addLog("warn", "DoH endpoint reachable but returned no A record for the test target.");
                    }
                } else {
                    this.addLog("error", `DoH endpoint failed to respond within ${timeoutMs}ms.`);
                }

                if (mode === "auto" && secondary && secondary.doh !== provider.doh && !signal.aborted) {
                    this.addLog("info", `Testing backup DoH endpoint (${this.secondaryProviderName}): ${secondary.doh}`);
                    const backupLatency = await this.pingEndpoint(secondary.doh);
                    if (signal.aborted) return;
                    if (backupLatency >= 0) {
                        this.addLog("success", `Backup DoH endpoint reachable in ${backupLatency}ms.`);
                    } else {
                        this.addLog("warn", `Backup DoH endpoint failed to respond within ${timeoutMs}ms.`);
                    }
                }
            }

            if (signal.aborted) return;

            if (mode === "dot" || mode === "auto") {
                if (!provider.dot) {
                    this.addLog("warn", `Provider "${this.selectedProviderName}" has no DoT (port 853) endpoint configured; skipping DoT test.`);
                } else {
                    const targetHost = provider.fallback || await this.queryDoH(provider.doh, provider.dot, timeoutMs).catch(() => null);
                    if (signal.aborted) return;
                    if (!targetHost) {
                        this.addLog("error", `Could not resolve DoT host "${provider.dot}" over encrypted DNS.`);
                    } else {
                        this.addLog("info", `Testing DoT endpoint: ${provider.dot}:853 (via ${targetHost})`);
                        try {
                            const start = Date.now();
                            const dotIp = await this.queryDoT(provider.dot, targetHost, "discord.com", timeoutMs);
                            if (signal.aborted) return;
                            const rtt = Date.now() - start;
                            if (dotIp) {
                                this.addLog("success", `DoT endpoint reachable in ${rtt}ms. "discord.com" -> ${dotIp}`);
                            } else {
                                this.addLog("warn", `DoT handshake succeeded in ${rtt}ms but returned no A record for the test target.`);
                            }
                        } catch (dotErr: unknown) {
                            if (!signal.aborted) {
                                const msg = dotErr instanceof Error ? dotErr.message : String(dotErr);
                                this.addLog("error", `DoT test failed: ${msg}`);
                            }
                        }
                    }
                }
            }

            if (signal.aborted) return;

            const testIp = await this.resolveHostname("discord.com");
            if (signal.aborted) return;
            if (testIp) {
                this.addLog("info", `Resolver cache target "discord.com" -> ${testIp}`);
            } else {
                this.addLog("warn", "Resolver could not resolve the cache test target \"discord.com\".");
            }
            this.addLog("info", `DNS cache status: ${this.cache.size}/${this.cacheMaxCapacity} entries stored`);
            this.addLog("success", `Diagnostic run [${mode.toUpperCase()}] completed.`);
        } catch (err: unknown) {
            if (!signal.aborted) {
                const msg = err instanceof Error ? err.message : String(err);
                this.addLog("error", `Diagnostic failed: ${msg}`);
            }
        } finally {
            this.isDiagnosticRunning = false;
            this.abortDiagnosticController = null;
        }
    }
}

export const dnsResolver = new DnsResolverEngine();
